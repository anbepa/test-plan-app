/** Copilot con el SDK oficial, dentro de la misma función: una sesión nueva por petición, que se borra al terminar. */
import { ApiError } from '../../_session';
import { AUTO_MODEL, type GithubChatRequest, type GithubModelInfo, type GithubModelsListing } from './_copilot';
import {
  readChosenModel,
  readReply,
  type ReplyOptions,
  type SdkReply,
  type SdkSession,
  toApiError,
} from './_sdk-reply';
import { toSdkTurn } from './_sdk-messages';

type CopilotClient = import('@microsoft/copilot-sdk').CopilotClient;
type SessionInferenceOptions = import('@microsoft/copilot-sdk').SessionInferenceOptions;
type SdkTurn = ReturnType<typeof toSdkTurn>;

/** El SDK no arrancó en esta función: se puede atender la petición por la conexión directa. */
export class SdkUnavailableError extends Error {
  override readonly name = 'SdkUnavailableError';
}

/** Por debajo del maxDuration de la función (300 s), para poder responder con un error claro. */
const REPLY_TIMEOUT_MS = 280_000;

/** Copilot elige el modelo en menos de un segundo; pasado este tiempo responde sin «Profundo». */
const CHOICE_TIMEOUT_MS = 10_000;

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

/**
 * Nivel sin «Profundo». El SDK siempre pide uno ("medium" si no se le dice) y con él los modelos escriben
 * bastante más que por la conexión directa; "low" es el más parecido.
 */
const QUICK_EFFORT = 'low';

/** El nivel que pide la app con «Profundo». */
const DEEP_EFFORT = 'high';

/** Niveles que admite cada modelo. Son datos del catálogo, iguales para todos los usuarios. */
const effortsByModel = new Map<string, readonly string[]>();

/** `reasoningEffort` solo viene si se pidió «Profundo» y el modelo lo aplicó; `autoModel`, con «Automático». */
export type SdkChatReply = SdkReply & { reasoningEffort?: string; autoModel?: string };

/** Responde un paso del chat. Las herramientas solo se declaran: las ejecuta el navegador. */
export function sdkChat(
  token: string,
  request: GithubChatRequest,
  options: Omit<ReplyOptions, 'timeoutMs'> = {},
): Promise<SdkChatReply> {
  return withClient(token, async (client) => {
    const turn = toSdkTurn(request);
    const model = await modelToAnswer(client, request, turn);
    const deep = await supportedEffort(client, model, request.reasoning_effort);
    const reasoningEffort = deep ?? (await supportedEffort(client, model, QUICK_EFFORT));
    const inference = {
      ...(reasoningEffort ? { reasoningEffort } : {}),
      // Sin este tope el modelo puede escribir hasta su máximo y tardar minutos.
      ...(request.max_tokens ? { capabilities: { limits: { max_output_tokens: request.max_tokens } } } : {}),
    };
    return withSession(client, { model, turn, inference }, async (session) => {
      const reply = await readReply(session, { ...options, timeoutMs: REPLY_TIMEOUT_MS });
      return { ...reply, ...(deep ? { reasoningEffort: reply.effort ?? deep } : {}) };
    });
  });
}

/**
 * El SDK rechaza el nivel de razonamiento con «Automático». Para «Profundo», Copilot elige primero (se corta
 * antes de que escriba) y ese modelo responde después con el nivel pedido.
 */
async function modelToAnswer(client: CopilotClient, request: GithubChatRequest, turn: SdkTurn): Promise<string> {
  if (request.model !== AUTO_MODEL || !request.reasoning_effort) return request.model;
  const chosen = await withSession(client, { model: AUTO_MODEL, turn }, (session) =>
    readChosenModel(session, CHOICE_TIMEOUT_MS),
  );
  return chosen ?? AUTO_MODEL;
}

interface SessionSetup {
  model: string;
  turn: SdkTurn;
  inference?: SessionInferenceOptions;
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
      inference: inference ?? {},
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

/** Modelos de chat de la cuenta, con los niveles de razonamiento que admite cada uno. */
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
      reasoning: true,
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
        reasoning: !!model.supportedReasoningEfforts?.includes(DEEP_EFFORT),
      }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
    return { source: 'copilot', models: offered ? [automatic, ...concrete] : concrete };
  });
}

/** Diagnóstico temporal: qué niveles anuncia cada modelo y cuáles acepta el SDK, sin llamar a ningún modelo. */
export function probeEfforts(token: string): Promise<unknown> {
  return withClient(token, async (client) => {
    const models = await client.listModels();
    const levels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'inventado'];
    const turn = toSdkTurn({ model: 'x', messages: [{ role: 'user', content: 'hola' }] });
    return Promise.all(
      models.map(async (model) => {
        const accepted: string[] = [];
        const rejected: Record<string, string> = {};
        for (const level of levels) {
          await withSession(client, { model: model.id, turn, inference: { reasoningEffort: level } }, async () => {
            accepted.push(level);
          }).catch((error: Error) => (rejected[level] = error.message.slice(-140)));
        }
        return {
          id: model.id,
          announced: model.supportedReasoningEfforts,
          byDefault: model.defaultReasoningEffort,
          accepted,
          rejected,
        };
      }),
    );
  });
}
