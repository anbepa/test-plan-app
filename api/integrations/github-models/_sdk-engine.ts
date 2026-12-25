/** Copilot con el SDK oficial, dentro de la misma función: una sesión nueva por petición, que se borra al terminar. */
import { ApiError } from '../../_session';
import { AUTO_MODEL, type GithubChatRequest, type GithubModelInfo, type GithubModelsListing } from './_copilot';
import { readReply, type ReplyOptions, type SdkReply, type SdkSession, toApiError } from './_sdk-reply';
import { outputLimit } from '../../_usecases/copilot-connection';
import { toSdkTurn } from './_sdk-messages';

type CopilotClient = import('@microsoft/copilot-sdk').CopilotClient;
type SessionInferenceOptions = import('@microsoft/copilot-sdk').SessionInferenceOptions;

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

/** Niveles que admite cada modelo. Son datos del catálogo, iguales para todos los usuarios. */
const effortsByModel = new Map<string, readonly string[]>();

/** `autoModel`: el modelo que eligió Copilot en «Automático». */
export type SdkChatReply = SdkReply & { autoModel?: string };

/** Responde un paso del chat. Las herramientas solo se declaran: las ejecuta el navegador. */
export function sdkChat(
  token: string,
  request: GithubChatRequest,
  options: Omit<ReplyOptions, 'timeoutMs'> = {},
): Promise<SdkChatReply> {
  return withClient(token, async (client) => {
    const reasoningEffort = await supportedEffort(client, request.model, request.reasoning_effort);
    const inference = {
      ...(reasoningEffort ? { reasoningEffort } : {}),
      // Sin tope el modelo puede escribir hasta su máximo y tardar minutos.
      ...(request.max_tokens
        ? { capabilities: { limits: { max_output_tokens: outputLimit(request.max_tokens, reasoningEffort) } } }
        : {}),
    };
    return withSession(client, { model: request.model, turn: toSdkTurn(request), inference }, (session) =>
      readReply(session, { ...options, timeoutMs: REPLY_TIMEOUT_MS }),
    );
  });
}

interface SessionSetup {
  model: string;
  turn: ReturnType<typeof toSdkTurn>;
  inference: SessionInferenceOptions;
}

/** Una sesión con la conversación ya cargada, que se borra al terminar. */
async function withSession<T>(
  client: CopilotClient,
  { model, turn, inference }: SessionSetup,
  use: (session: SdkSession) => Promise<T>,
): Promise<T> {
  const session = await client
    .createSession({
      model,
      systemMessage: { mode: 'replace', content: turn.system },
      inference,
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
    return await use({
      on: (handler) => session.on(handler),
      answer: () => session.rpc.sendMessages({ messages: [] }),
    });
  } finally {
    await session.abort().catch(() => undefined);
    await session.disconnect().catch(() => undefined);
    await client.deleteSession(session.sessionId).catch(() => undefined);
  }
}

/** El nivel pedido, solo si el modelo lo admite: con otro, el SDK rechaza la sesión. */
async function supportedEffort(client: CopilotClient, model: string, wanted?: string): Promise<string | undefined> {
  if (!wanted) return undefined;
  if (!effortsByModel.has(model)) {
    const models = await client.listModels().catch(() => []);
    models.forEach((item) => effortsByModel.set(item.id, item.supportedReasoningEfforts ?? []));
  }
  return effortsByModel.get(model)?.includes(wanted) ? wanted : undefined;
}

export const readQuota = (token: string) =>
  withClient(token, (client) => client.rpc.account.getQuota({ gitHubToken: token }));

/** Modelos de chat de la cuenta, con los niveles de esfuerzo que admite cada uno. «Automático» no admite ninguno. */
export function listSdkModels(token: string): Promise<GithubModelsListing> {
  return withClient(token, async (client) => {
    const models = await client.listModels().catch((error: Error) => {
      throw new ApiError(502, `No se pudo consultar el catálogo de Copilot: ${error.message}`);
    });
    const { auto } = await client.rpc.models.list({}).catch(() => ({ auto: undefined }));
    const offered = auto?.tiers.some((tier) => tier.id === auto.defaultTier && tier.status.enabled);
    const automatic: GithubModelInfo = {
      id: AUTO_MODEL,
      displayName: 'Automático',
      publisher: 'Copilot elige',
      tools: true,
    };
    const concrete = models
      .filter((model) => model.id !== AUTO_MODEL)
      .map((model): GithubModelInfo => ({
        id: model.id,
        displayName: model.name || model.id,
        publisher: model.vendor || 'GitHub',
        category: model.modelPickerCategory,
        multiplier: model.billing?.multiplier,
        tools: model.capabilities?.supports?.toolCalls,
        maxOutputTokens: model.capabilities?.limits?.max_output_tokens,
        efforts: model.supportedReasoningEfforts,
        defaultEffort: model.defaultReasoningEffort,
      }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
    return { source: 'copilot', models: offered ? [automatic, ...concrete] : concrete };
  });
}
