import type { VercelRequest, VercelResponse } from '@vercel/node';
import { ApiError, getAuthenticatedUser, toErrorResponse } from '../_session';
import { getGithubConnectionWithSecret } from './github-models/_shared';

/**
 * Diagnóstico temporal: ¿el SDK oficial de Copilot corre dentro de una función de Vercel?
 *   GET  → arranque, memoria y modelos disponibles.
 *   POST → además, una pregunta mínima con razonamiento.
 * Exige sesión de la app y nunca devuelve el token.
 */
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
        report['respuesta'] = await ask(client, secret.selected_model, lap);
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

async function ask(client: Awaited<ReturnType<typeof startClient>>, model: string, lap: () => number) {
  const usage: unknown[] = [];
  let reasoning = 0;
  let firstTokenMs = 0;
  const session = await client.createSession({
    model,
    events: { streaming: true },
    systemMessage: { mode: 'replace', content: 'Responde en español y en una sola línea.' },
    inference: { reasoningEffort: 'high' },
    tools: { availableTools: [] },
  });
  try {
    session.on((event) => {
      if (event.type === 'assistant.reasoning_delta') reasoning += event.data.deltaContent.length;
      if (event.type === 'assistant.message_delta' && !firstTokenMs) firstTokenMs = lap();
      if (event.type === 'assistant.usage') usage.push(event.data);
    });
    const answer = await session.sendAndWait({ prompt: '¿Cuánto es 17 por 23? Solo el número.' }, 45000);
    return { texto: answer?.data.content, letrasDeRazonamiento: reasoning, primerTextoMs: firstTokenMs, uso: usage };
  } finally {
    await session.disconnect().catch(() => undefined);
  }
}
