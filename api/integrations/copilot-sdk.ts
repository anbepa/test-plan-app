import type { VercelRequest, VercelResponse } from '@vercel/node';
import { ApiError, getAuthenticatedUser, toErrorResponse } from '../_session';
import { getGithubConnectionWithSecret } from './github-models/_shared';

/**
 * Diagnóstico temporal: ¿el SDK oficial de Copilot corre dentro de una función de Vercel?
 *   GET  → arranque, memoria y modelos disponibles.
 *   POST → además, un paso real de agente: pide una herramienta y, en otra sesión con la
 *          conversación importada, responde con su resultado (como hace el navegador hoy).
 * Exige sesión de la app y nunca devuelve el token.
 */
type Client = Awaited<ReturnType<typeof startClient>>;
type Session = Awaited<ReturnType<Client['createSession']>>;
type ConversationEvent = Parameters<Session['rpc']['history']['importConversation']>[0]['events'][number];
type ToolCall = NonNullable<Extract<ConversationEvent, { type: 'assistant.message' }>['data']['toolRequests']>[number];

const loadedAt = Date.now();
let calls = 0;

const megabytes = (bytes: number): number => Math.round(bytes / 1e6);

async function startClient(token: string) {
  process.env['COPILOT_TELEMETRY_DISABLED'] = 'true';
  const { CopilotClient, RuntimeConnection } = await import('@microsoft/copilot-sdk');
  const client = new CopilotClient({
    mode: 'empty',
    runtime: RuntimeConnection.forInProcess({ baseDirectory: '/tmp/copilot' }),
    github: { token, useLoggedInUser: false },
  });
  await client.start();
  return client;
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  try {
    const user = await getAuthenticatedUser(req.headers);
    const secret = await getGithubConnectionWithSecret(user.id);
    if (!secret?.token) throw new ApiError(404, 'GitHub no está conectado para tu usuario.');

    const report: Record<string, unknown> = {
      llamada: ++calls,
      node: process.version,
      region: process.env['VERCEL_REGION'],
      tipoToken: secret.token.slice(0, 4),
      modelo: secret.selected_model,
      cargaMs: Date.now() - loadedAt,
    };
    const startedAt = Date.now();
    const lap = (): number => Date.now() - startedAt;

    const client = await startClient(secret.token);
    report['arranqueMs'] = lap();
    report['memoriaArranqueMb'] = megabytes(process.memoryUsage().rss);
    try {
      const models = await client.listModels();
      report['modelosMs'] = lap();
      report['modelos'] = models.map((m) => ({
        id: m.id,
        razona: m.capabilities?.supports?.reasoningEffort,
        niveles: m.supportedReasoningEfforts,
      }));
      if (req.method === 'POST' && secret.selected_model) {
        report['respuesta'] = await agentTurn(client, String(req.body?.modelo || secret.selected_model));
      }
    } catch (error) {
      report['errorCopilot'] = String((error as Error)?.message).slice(0, 400);
    } finally {
      await client.stop().catch(() => undefined);
    }
    report['totalMs'] = lap();
    report['memoriaFinalMb'] = megabytes(process.memoryUsage().rss);
    res.status(200).json(report);
  } catch (error: unknown) {
    const { status, body } = toErrorResponse(error);
    res.status(status).json(body);
  }
}

const QUESTION = '¿Cuántos casos tiene el plan "Ingreso"? Usa la herramienta.';

/** Una sesión nueva por paso: el navegador guarda la conversación y ejecuta las herramientas. */
async function step(client: Client, model: string, prompt: string, history: ConversationEvent[]) {
  const startedAt = Date.now();
  let reasoning = 0;
  let usage: Record<string, unknown> = {};
  const session = await client.createSession({
    model,
    events: { streaming: true },
    systemMessage: { mode: 'replace', content: 'Eres un asistente de QA. Responde en español y en una sola línea.' },
    inference: { reasoningEffort: 'high' },
    tools: {
      availableTools: ['custom:*'],
      definitions: [
        {
          name: 'contar_casos',
          // Solo se declara: la ejecuta el navegador, que ya tiene sus propias aprobaciones.
          skipPermission: true,
          description: 'Devuelve cuántos casos tiene un plan de pruebas.',
          parameters: { type: 'object', properties: { plan: { type: 'string' } }, required: ['plan'] },
        },
      ],
    },
  });
  try {
    if (history.length) await session.rpc.history.importConversation({ events: history });
    const result = await new Promise<{ texto?: string; herramienta?: ToolCall; error?: string }>((resolve) => {
      const timer = setTimeout(() => resolve({ error: 'sin respuesta en 40 s' }), 40000);
      const finish = (value: { texto?: string; herramienta?: ToolCall; error?: string }): void => {
        clearTimeout(timer);
        resolve(value);
      };
      session.on((event) => {
        if (event.type === 'assistant.reasoning_delta') reasoning += event.data.deltaContent.length;
        if (event.type === 'assistant.usage') {
          const { inputTokens, outputTokens, reasoningTokens, initiator } = event.data;
          const { copilotUsage } = event.data as { copilotUsage?: { totalNanoAiu?: number } };
          usage = {
            inputTokens,
            outputTokens,
            reasoningTokens,
            initiator,
            creditos: (copilotUsage?.totalNanoAiu ?? 0) / 1e9,
          };
        }
        if (event.type === 'session.error') finish({ error: event.data.message });
        if (event.type === 'external_tool.requested') {
          const { toolCallId, toolName, arguments: args } = event.data;
          finish({ herramienta: { toolCallId, name: toolName, arguments: args as ToolCall['arguments'] } });
        }
        if (event.type === 'assistant.message' && !event.data.toolRequests?.length) {
          finish({ texto: event.data.content });
        }
      });
      session.send({ prompt }).catch((error: Error) => finish({ error: error.message }));
    });
    return { ...result, ms: Date.now() - startedAt, letrasDeRazonamiento: reasoning, uso: usage };
  } finally {
    await session.abort().catch(() => undefined);
    await session.disconnect().catch(() => undefined);
  }
}

async function agentTurn(client: Client, model: string) {
  const first = await step(client, model, QUESTION, []);
  if (!first.herramienta) return { first };
  const call = first.herramienta;
  const second = await step(client, model, 'Continúa con el resultado de la herramienta.', [
    { type: 'user.message', data: { content: QUESTION } },
    { type: 'assistant.message', data: { messageId: 'paso-1', content: '', toolRequests: [call] } },
    {
      type: 'tool.execution_start',
      data: { toolCallId: call.toolCallId, toolName: call.name, arguments: call.arguments },
    },
    {
      type: 'tool.execution_complete',
      data: { toolCallId: call.toolCallId, success: true, result: { content: '{"casos": 14}' } },
    },
  ]);
  return { first, second };
}
