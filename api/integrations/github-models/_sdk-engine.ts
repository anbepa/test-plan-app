/** Copilot con el SDK oficial, dentro de la misma función: una sesión nueva por petición, que se borra al terminar. */
import { ApiError } from '../../_session';
import type { GithubChatRequest, GithubModelInfo, GithubModelsListing } from './_copilot';
import { readReply, type ReplyOptions, type SdkReply, type SdkSession, toApiError } from './_sdk-reply';
import { toSdkTurn } from './_sdk-messages';

type CopilotClient = import('@microsoft/copilot-sdk').CopilotClient;

/** El SDK no arrancó en esta función: se puede atender la petición por la conexión directa. */
export class SdkUnavailableError extends Error {
  override readonly name = 'SdkUnavailableError';
}

/** Por debajo del maxDuration de la función (300 s), para poder responder con un error claro. */
const REPLY_TIMEOUT_MS = 280_000;

/** Lo único que se puede escribir en Vercel. Cada sesión se borra al responder. */
const DATA_DIRECTORY = '/tmp/copilot';

/** Un cliente por petición: cada usuario usa solo su propia conexión de GitHub. */
async function withClient<T>(token: string, use: (client: CopilotClient) => Promise<T>): Promise<T> {
  let client: CopilotClient;
  try {
    process.env['COPILOT_TELEMETRY_DISABLED'] = 'true';
    const sdk = await import('@microsoft/copilot-sdk');
    client = new sdk.CopilotClient({
      // "empty": sin archivos, comandos ni herramientas propias del SDK; solo las que envía la app.
      mode: 'empty',
      runtime: sdk.RuntimeConnection.forInProcess({ baseDirectory: DATA_DIRECTORY }),
      github: { token, useLoggedInUser: false },
    });
    await client.start();
  } catch (error) {
    throw new SdkUnavailableError((error as Error)?.message || 'El SDK de Copilot no arrancó.');
  }
  try {
    return await use(client);
  } finally {
    await client.stop().catch(() => undefined);
  }
}

export type SdkChatReply = SdkReply & { reasoningEffort?: string };

/** Responde un paso del chat. Las herramientas solo se declaran: las ejecuta el navegador. */
export function sdkChat(
  token: string,
  request: GithubChatRequest,
  options: Omit<ReplyOptions, 'timeoutMs'> = {},
): Promise<SdkChatReply> {
  return withClient(token, async (client) => {
    const turn = toSdkTurn(request);
    const reasoningEffort = await supportedEffort(client, request);
    const session = await client
      .createSession({
        model: request.model,
        systemMessage: { mode: 'replace', content: turn.system },
        inference: {
          ...(reasoningEffort ? { reasoningEffort } : {}),
          // Sin este tope el modelo puede escribir hasta su máximo y tardar minutos.
          ...(request.max_tokens ? { capabilities: { limits: { max_output_tokens: request.max_tokens } } } : {}),
        },
        events: { streaming: true },
        state: { infiniteSessions: { enabled: false } },
        // El SDK se conecta solo a las herramientas de GitHub; la app no las usa y retrasan la respuesta.
        mcp: { disabledServers: ['github-mcp-server'] },
        tools: { definitions: turn.tools, availableTools: ['custom:*'], largeOutput: { enabled: false } },
      })
      .catch((error: Error) => {
        throw toApiError({ message: error.message });
      });
    try {
      await session.rpc.history.importConversation({ events: turn.history });
      const conversation: SdkSession = {
        on: (handler) => session.on(handler),
        answer: () => session.rpc.sendMessages({ messages: [] }),
      };
      const reply = await readReply(conversation, { ...options, timeoutMs: REPLY_TIMEOUT_MS });
      return { ...reply, ...(reasoningEffort ? { reasoningEffort } : {}) };
    } finally {
      await session.abort().catch(() => undefined);
      await session.disconnect().catch(() => undefined);
      await client.deleteSession(session.sessionId).catch(() => undefined);
    }
  });
}

/** Solo se pide razonamiento si el modelo lo admite; si no, responde normal en vez de fallar. */
async function supportedEffort(client: CopilotClient, request: GithubChatRequest): Promise<string | undefined> {
  const wanted = request.reasoning_effort;
  if (!wanted) return undefined;
  const models = await client.listModels().catch(() => []);
  const levels = models.find((model) => model.id === request.model)?.supportedReasoningEfforts ?? [];
  return levels.includes(wanted) ? wanted : undefined;
}

/** Modelos de chat de la cuenta, con los niveles de razonamiento que admite cada uno. */
export function listSdkModels(token: string): Promise<GithubModelsListing> {
  return withClient(token, async (client) => {
    const models = await client.listModels().catch((error: Error) => {
      throw new ApiError(502, `No se pudo consultar el catálogo de Copilot: ${error.message}`);
    });
    return {
      source: 'copilot',
      models: models
        .filter((model) => model.id !== 'auto')
        .map((model): GithubModelInfo => ({
          id: model.id,
          displayName: model.name || model.id,
          publisher: model.vendor || 'GitHub',
          category: model.modelPickerCategory,
          multiplier: model.billing?.multiplier,
          tools: model.capabilities?.supports?.toolCalls,
          maxOutputTokens: model.capabilities?.limits?.max_output_tokens,
          reasoning: !!model.supportedReasoningEfforts?.length,
        }))
        .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    };
  });
}
