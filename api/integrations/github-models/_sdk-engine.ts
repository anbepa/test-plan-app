/** Copilot con el SDK oficial, dentro de la misma función: una sesión nueva por petición, que se borra al terminar. */
import { ApiError } from '../../_session';
import { AUTO_MODEL, type GithubChatRequest, type GithubModelInfo, type GithubModelsListing } from './_copilot';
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

/**
 * Nivel sin «Profundo». El SDK siempre pide uno ("medium" si no se le dice) y con él los modelos escriben
 * bastante más que por la conexión directa; "low" es el más parecido.
 */
const QUICK_EFFORT = 'low';

/** Qué se le pide a Copilot al elegir con «Automático». Las demás preferencias usan varios modelos a la vez. */
const AUTO_TIER = { quick: 'efficiency', deep: 'intelligence' } as const;

/** Niveles que admite cada modelo. Son datos del catálogo, iguales para todos los usuarios. */
const effortsByModel = new Map<string, readonly string[]>();

/** `reasoningEffort` solo viene si se pidió «Profundo» y el modelo lo aplicó; `autoModel`, con «Automático». */
export type SdkChatReply = SdkReply & { reasoningEffort?: string; autoModel?: string; probe?: string[] };

/** Responde un paso del chat. Las herramientas solo se declaran: las ejecuta el navegador. */
export function sdkChat(
  token: string,
  request: GithubChatRequest,
  options: Omit<ReplyOptions, 'timeoutMs'> = {},
): Promise<SdkChatReply> {
  return withClient(token, async (client) => {
    const turn = toSdkTurn(request);
    const auto = request.model === AUTO_MODEL;
    const deep = await supportedEffort(client, request.model, request.reasoning_effort);
    const reasoningEffort = deep ?? (await supportedEffort(client, request.model, QUICK_EFFORT));
    const autoTier = request.probe_tier ?? (request.reasoning_effort ? AUTO_TIER.deep : AUTO_TIER.quick);
    const probe: string[] = [];
    const session = await client
      .createSession({
        model: request.model,
        ...(auto ? { github: { capi: { autoTier } } } : {}),
        systemMessage: { mode: 'replace', content: turn.system },
        inference: {
          ...(reasoningEffort ? { reasoningEffort } : {}),
          ...(request.probe_tier && request.reasoning_effort ? { reasoningEffort: request.reasoning_effort } : {}),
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
      session.on((event) => {
        const data = event.data as Record<string, unknown>;
        if (/auto_mode|fusion|model_change|session.error/.test(event.type)) {
          probe.push(event.type + ' ' + JSON.stringify(data).slice(0, 700));
        }
        if (event.type === 'assistant.usage') {
          const { model, cost, reasoningEffort, isAuto, routedAutoTier, inputTokens, outputTokens } = data;
          const usage = JSON.stringify(data['copilotUsage'] ?? null).slice(0, 400);
          probe.push(JSON.stringify({ model, cost, reasoningEffort, isAuto, routedAutoTier, inputTokens, outputTokens }) + usage);
        }
      });
      const conversation: SdkSession = {
        on: (handler) => session.on(handler),
        answer: () => session.rpc.sendMessages({ messages: [] }),
      };
      const reply = await readReply(conversation, { ...options, timeoutMs: REPLY_TIMEOUT_MS });
      // Con «Automático» el nivel lo decide Copilot junto con el modelo.
      const applied = auto && request.reasoning_effort ? reply.effort : deep;
      return { ...reply, ...(applied ? { reasoningEffort: applied } : {}), probe };
    } finally {
      await session.abort().catch(() => undefined);
      await session.disconnect().catch(() => undefined);
      await client.deleteSession(session.sessionId).catch(() => undefined);
    }
  });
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
    const probe = await client.rpc.models.list({}).then(
      (list) => ({ auto: list.auto ?? null, ids: list.models.map((m) => m.id) }),
      (error: Error) => ({ error: error.message.slice(0, 300) }),
    );
    const diagnostic = JSON.stringify({ listed: models.some((m) => m.id === AUTO_MODEL), ...probe, bill: models.map((m) => [m.id, m.billing]) });
    const tiers = (auto?.tiers ?? []).filter((tier) => tier.status.enabled).map((tier) => tier.id);
    const automatic: GithubModelInfo[] = tiers.includes(AUTO_TIER.quick)
      ? [
          {
            id: AUTO_MODEL,
            displayName: 'Automático',
            publisher: 'Copilot elige',
            tools: true,
            reasoning: tiers.includes(AUTO_TIER.deep),
          },
        ]
      : [];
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
        reasoning: !!model.supportedReasoningEfforts?.length,
      }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
    return { source: 'copilot', models: [...automatic, ...concrete], error: diagnostic };
  });
}
