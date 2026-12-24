/** Copilot: token de sesión, catálogo de modelos e inferencia (normal y en streaming). */
import { http } from '../../_http';
import { ApiError } from '../../_session';
import { ghFetchJson, ghTimeoutMs } from './_oauth';

export interface GithubModelInfo {
  id: string;
  displayName: string;
  publisher: string;
  /** Metadatos que informa el catálogo de Copilot (todos opcionales). */
  family?: string;
  /** lightweight | versatile | powerful (model_picker_category). */
  category?: string;
  /** Multiplicador de solicitudes premium (0 = incluido, mayor = más caro). */
  multiplier?: number;
  preview?: boolean;
  streaming?: boolean;
  tools?: boolean;
  maxOutputTokens?: number;
  /** Niveles de esfuerzo que admite; no viene si el modelo no deja elegirlo. */
  efforts?: string[];
  /** El nivel que usa si el usuario no elige otro. */
  defaultEffort?: string;
}

export interface GithubModelsListing {
  models: GithubModelInfo[];
  /** copilot = catálogo real de la cuenta; fallback = lista genérica sin verificar. */
  source: 'copilot' | 'catalog' | 'fallback';
  /** Por qué se usó el respaldo (diagnóstico visible en Parámetros del agente). */
  error?: string;
}
// Timeout específico (más amplio) para la inferencia de chat: generar respuestas
// largas (max_tokens altos) supera fácilmente los 15s. Se mantiene por debajo del
// maxDuration de la función en Vercel (60s) para poder devolver un error limpio.
function ghInferenceTimeoutMs(): number {
  return Number(process.env['GITHUB_MODELS_INFERENCE_TIMEOUT_MS'] || 55000);
}

export async function listGithubModels(token: string): Promise<GithubModelsListing> {
  // Si hay un catálogo custom configurado, respétalo.
  const catalogUrl = process.env['GITHUB_MODELS_CATALOG_URL'];
  if (catalogUrl) {
    const { ok, data } = await ghFetchJson(catalogUrl, { headers: { Authorization: `Bearer ${token}` } });
    const raw = data?.data || data?.models;
    if (ok && Array.isArray(raw)) {
      return {
        source: 'catalog',
        models: raw.map((m: any) => ({
          id: m.id || m.name,
          displayName: m.display_name || m.name || m.id,
          publisher: m.publisher || m.vendor || 'GitHub',
        })),
      };
    }
  }

  let listError = '';

  // Por defecto, listar los modelos REALMENTE soportados por el endpoint de
  // chat de Copilot (api.githubcopilot.com/models). Los ids de este catálogo
  // son los únicos válidos para /chat/completions; usar el catálogo genérico de
  // GitHub Models produce "The requested model is not supported.".
  try {
    const copilotToken = await exchangeCopilotToken(token);
    const modelsUrl = process.env['GITHUB_COPILOT_MODELS_URL'] || 'https://api.githubcopilot.com/models';
    const {
      ok,
      status: modelsStatus,
      data,
    } = await ghFetchJson(modelsUrl, {
      headers: {
        Authorization: `Bearer ${copilotToken}`,
        'Copilot-Integration-Id': ghIntegrationId(),
        'Editor-Version': ghEditorVersion(),
        'Editor-Plugin-Version': ghPluginVersion(),
        'User-Agent': ghUserAgent(),
      },
    });
    const raw = data?.data || data?.models;
    if (ok && Array.isArray(raw)) {
      const seen = new Set<string>();
      const models = raw
        .filter((m: any) => {
          // Solo modelos habilitados para chat.
          const enabled = m?.model_picker_enabled !== false;
          const capChat = !m?.capabilities?.type || m.capabilities.type === 'chat';
          return enabled && capChat;
        })
        .map((m: any): GithubModelInfo => ({
          id: m.id || m.name,
          displayName: m.name || m.id,
          publisher: m.vendor || m.publisher || 'GitHub',
          family: m?.capabilities?.family || undefined,
          category: m?.model_picker_category || undefined,
          multiplier: typeof m?.billing?.multiplier === 'number' ? m.billing.multiplier : undefined,
          preview: typeof m?.preview === 'boolean' ? m.preview : undefined,
          streaming:
            typeof m?.capabilities?.supports?.streaming === 'boolean' ? m.capabilities.supports.streaming : undefined,
          tools:
            typeof m?.capabilities?.supports?.tool_calls === 'boolean' ? m.capabilities.supports.tool_calls : undefined,
          maxOutputTokens:
            typeof m?.capabilities?.limits?.max_output_tokens === 'number'
              ? m.capabilities.limits.max_output_tokens
              : undefined,
        }))
        .filter((m: GithubModelInfo) => {
          if (!m.id || seen.has(m.id)) return false;
          seen.add(m.id);
          return true;
        });
      if (models.length > 0) return { models, source: 'copilot' };
      listError = 'El catálogo de Copilot respondió sin modelos de chat habilitados.';
    } else {
      listError = `El catálogo de Copilot respondió HTTP ${modelsStatus}${ok ? ' sin lista de modelos' : ''}.`;
    }
  } catch (error) {
    listError = (error as Error)?.message || 'No se pudo consultar el catálogo de Copilot.';
    console.error('[GITHUB_MODELS][LIST_MODELS][COPILOT_ERROR]', {
      message: (error as Error)?.message,
    });
  }

  // Lista genérica SIN verificar (solo para el selector de Configuración).
  return {
    source: 'fallback',
    error: listError || undefined,
    models: [
      { id: 'gpt-4o', displayName: 'GPT-4o', publisher: 'OpenAI' },
      { id: 'gpt-4o-mini', displayName: 'GPT-4o mini', publisher: 'OpenAI' },
      { id: 'o1', displayName: 'o1', publisher: 'OpenAI' },
      { id: 'o1-mini', displayName: 'o1-mini', publisher: 'OpenAI' },
      { id: 'claude-3.5-sonnet', displayName: 'Claude 3.5 Sonnet', publisher: 'Anthropic' },
    ],
  };
}

/**
 * Comprueba que Copilot acepta el permiso recién dado, antes de reemplazar la conexión que ya funciona:
 * GitHub puede autorizar la app y aun así la cuenta no tener Copilot, o su empresa no permitirlo.
 */
export async function assertCopilotAccess(list: () => Promise<GithubModelsListing>): Promise<void> {
  const { models, source, error } = await list().catch((reason: Error): GithubModelsListing => ({
    models: [],
    source: 'fallback',
    error: reason.message,
  }));
  if (source !== 'fallback' && models.length) return;
  throw new ApiError(
    403,
    `GitHub autorizó la app, pero Copilot no aceptó la conexión. No se cambió la que tenías. ${error ?? ''}`.trim(),
  );
}

// ---------------------------------------------------------------------------
// Inferencia (chat/completions) contra GitHub Models
// ---------------------------------------------------------------------------
// Endpoint estándar de GitHub Models. Se puede sobreescribir por entorno.
// Flujo Copilot (igual que DBeaver/Copilot CLI):
//   1) OAuth device flow  -> gho_ token (ya lo tenemos)
//   2) Token exchange      -> GET api.github.com/copilot_internal/v2/token -> bearer efímero
//   3) Inferencia          -> POST api.githubcopilot.com/chat/completions
// Se leen al usarse (no al cargar el módulo), como el resto de la configuración de este archivo.
function ghCopilotTokenUrl(): string {
  return process.env['GITHUB_COPILOT_TOKEN_URL'] || 'https://api.github.com/copilot_internal/v2/token';
}
function ghCopilotChatUrl(): string {
  return process.env['GITHUB_COPILOT_CHAT_URL'] || 'https://api.githubcopilot.com/chat/completions';
}
// Metadatos de editor requeridos por los endpoints de Copilot.
function ghEditorVersion(): string {
  return process.env['GITHUB_COPILOT_EDITOR_VERSION'] || 'vscode/1.95.0';
}
function ghPluginVersion(): string {
  return process.env['GITHUB_COPILOT_PLUGIN_VERSION'] || 'copilot-chat/0.22.0';
}
function ghIntegrationId(): string {
  return process.env['GITHUB_COPILOT_INTEGRATION_ID'] || 'vscode-chat';
}
function ghUserAgent(): string {
  return process.env['GITHUB_COPILOT_USER_AGENT'] || 'GithubCopilot/1.155.0';
}

/**
 * Nivel 2: intercambia el token OAuth de GitHub (gho_) por un bearer token
 * efimero de Copilot llamando a /copilot_internal/v2/token.
 * Devuelve el string del token de sesion de Copilot.
 */
export async function exchangeCopilotToken(githubToken: string): Promise<string> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), ghTimeoutMs());
  try {
    const response = await http.fetch(ghCopilotTokenUrl(), {
      method: 'GET',
      headers: {
        Authorization: `token ${githubToken}`,
        'Editor-Version': ghEditorVersion(),
        'Editor-Plugin-Version': ghPluginVersion(),
        'User-Agent': ghUserAgent(),
        Accept: 'application/json',
      },
      signal: controller.signal as any,
    });

    const data = await response.json().catch(() => ({}));

    if (response.status === 401 || response.status === 403) {
      throw new ApiError(
        401,
        'Tu cuenta de GitHub no tiene una suscripcion de Copilot activa o el token no es valido.',
      );
    }
    if (!response.ok || !(data as any)?.token) {
      const detail = (data as any)?.message || `HTTP ${response.status}`;
      console.error('[GITHUB_MODELS][COPILOT_TOKEN_EXCHANGE][ERROR]', { status: response.status, detail });
      throw new ApiError(502, `No se pudo obtener el token de sesion de Copilot: ${detail}`);
    }

    return (data as any).token as string;
  } catch (error: unknown) {
    if (error instanceof ApiError) throw error;
    if (String((error as Error)?.message || '').includes('aborted')) {
      throw new ApiError(504, 'El intercambio de token con Copilot excedio el tiempo de espera.');
    }
    const err = error as any;
    console.error('[GITHUB_MODELS][COPILOT_TOKEN_EXCHANGE][FETCH_ERROR]', {
      url: ghCopilotTokenUrl(),
      name: err?.name,
      message: err?.message,
      code: err?.code || err?.cause?.code,
    });
    throw new ApiError(502, 'Error de conexion al obtener el token de Copilot.');
  } finally {
    clearTimeout(timeoutId);
  }
}

export interface GithubChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  // Tool calling (formato OpenAI): usado por el agente de exploración de código.
  tool_calls?: unknown[];
  tool_call_id?: string;
}

export interface GithubChatRequest {
  model: string;
  messages: GithubChatMessage[];
  temperature?: number;
  max_tokens?: number;
  response_format?: { type: 'json_object' | 'text' };
  tools?: unknown[];
  tool_choice?: unknown;
  stream_options?: { include_usage?: boolean };
  /** Esfuerzo elegido en Configuración: cuánto debe razonar el modelo. Solo lo aplica el SDK. */
  reasoning_effort?: string;
}

/** Modelos que rechazaron `tool_choice` forzado en esta instancia: no se vuelve a gastar una petición. */
const withoutForcedToolSupport = new Set<string>();

function forcedToolOf(request: GithubChatRequest): string | undefined {
  return (request.tool_choice as { function?: { name?: string } } | undefined)?.function?.name;
}

/** Algunos modelos (con razonamiento) no aceptan que se les obligue a usar una herramienta. */
export function isForcedToolRejected(detail: string): boolean {
  return /tool_choice/i.test(detail) && /not supported|unsupported/i.test(detail);
}

/** Misma petición con la herramienta en automático, pidiéndosela al modelo en el mensaje. */
function withAutomaticTool(request: GithubChatRequest, tool: string): GithubChatRequest {
  return {
    ...request,
    tool_choice: 'auto',
    messages: [...request.messages, { role: 'user', content: `Responde ahora llamando a la herramienta \`${tool}\`.` }],
  };
}

const errorDetail = (error: any, status: number): string => error?.error?.message || error?.message || `HTTP ${status}`;

/**
 * Envía el chat a Copilot. Si el modelo no acepta la herramienta forzada, repite en automático aquí
 * mismo: el navegador no ve un 502 ni se cambia de modelo. Los demás errores se traducen a ApiError.
 */
async function sendChat(
  copilotToken: string,
  request: GithubChatRequest,
  stream: boolean,
  signal?: AbortSignal,
): Promise<any> {
  const tool = forcedToolOf(request);
  if (tool && withoutForcedToolSupport.has(request.model)) {
    return sendChat(copilotToken, withAutomaticTool(request, tool), stream, signal);
  }
  const response = await http.fetch(ghCopilotChatUrl(), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${copilotToken}`,
      'Content-Type': 'application/json',
      Accept: stream ? 'text/event-stream' : 'application/json',
      'Copilot-Integration-Id': ghIntegrationId(),
      'Editor-Version': ghEditorVersion(),
      'Editor-Plugin-Version': ghPluginVersion(),
      'User-Agent': ghUserAgent(),
    },
    body: JSON.stringify({
      model: request.model,
      messages: request.messages,
      temperature: request.temperature ?? 0.5,
      max_tokens: request.max_tokens ?? 4000,
      ...(stream ? { stream: true } : {}),
      ...(request.response_format ? { response_format: request.response_format } : {}),
      ...(Array.isArray(request.tools) && request.tools.length > 0
        ? { tools: request.tools, ...(request.tool_choice ? { tool_choice: request.tool_choice } : {}) }
        : {}),
      ...(stream && request.stream_options ? { stream_options: request.stream_options } : {}),
    }),
    ...(signal ? { signal: signal as any } : {}),
  });
  if (response.ok) return response;

  const error = await response.json().catch(() => ({}));
  if (tool && isForcedToolRejected(errorDetail(error, response.status))) {
    withoutForcedToolSupport.add(request.model);
    return sendChat(copilotToken, request, stream, signal);
  }
  if (response.status === 401) {
    throw new ApiError(401, 'Token de GitHub inválido o expirado para inferencia.');
  }
  if (response.status === 404) {
    throw new ApiError(404, 'El modelo o el endpoint de GitHub Models no está disponible para tu cuenta.');
  }
  if (response.status === 429) {
    throw new ApiError(429, 'Se alcanzó el límite de uso de GitHub Models. Intenta más tarde.');
  }
  throw new ApiError(502, `GitHub Models devolvió un error: ${errorDetail(error, response.status)}`);
}

/**
 * Llama al endpoint de inferencia de GitHub Models con el token del usuario.
 * Devuelve la respuesta cruda en formato OpenAI-compatible
 * ({ choices: [{ message: { content }, finish_reason }], usage }).
 * Si GitHub Models falla, lanza ApiError.
 */
export async function githubModelsChatCompletion(token: string, request: GithubChatRequest): Promise<any> {
  // Nivel 2: intercambiar el token OAuth de GitHub por un token de sesion de Copilot.
  const copilotToken = await exchangeCopilotToken(token);

  // Nivel 3: llamar al endpoint de chat de Copilot con el token de sesion + headers.
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), ghInferenceTimeoutMs());
  try {
    const response = await sendChat(copilotToken, request, false, controller.signal);
    return await response.json().catch(() => ({}));
  } catch (error: unknown) {
    if (error instanceof ApiError) throw error;
    if (String((error as Error)?.message || '').includes('aborted')) {
      throw new ApiError(504, 'La inferencia con GitHub Models excedió el tiempo de espera.');
    }
    // Log detallado en Vercel para diagnosticar la causa real (DNS/TLS/red/token).
    const err = error as any;
    const cause = err?.cause || {};
    console.error('[GITHUB_MODELS][INFERENCE][FETCH_ERROR]', {
      url: ghCopilotChatUrl(),
      model: request.model,
      name: err?.name,
      message: err?.message,
      code: err?.code || cause?.code,
      errno: cause?.errno,
      causeMessage: cause?.message,
    });
    throw new ApiError(502, 'Error de conexión con GitHub Models.', {
      url: ghCopilotChatUrl(),
      name: err?.name || null,
      message: err?.message || null,
      code: err?.code || cause?.code || null,
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Igual que githubModelsChatCompletion pero en modo STREAM (SSE).
 * Devuelve la Response cruda de node-fetch para que el handler haga pipe del
 * body directamente al cliente (mismo patrón que deepseek-proxy). Esto evita el
 * 504 de Vercel en respuestas largas: los headers se envían de inmediato y los
 * tokens fluyen en tiempo real, manteniendo viva la conexión.
 */
export async function githubModelsChatCompletionStream(token: string, request: GithubChatRequest): Promise<any> {
  const copilotToken = await exchangeCopilotToken(token);
  return sendChat(copilotToken, request, true);
}

/** Modelo «Automático»: Copilot elige uno de la cuenta según la tarea. Solo existe con el SDK. */
export const AUTO_MODEL = 'auto';

/** Con «Automático», los pasos siguientes de una pregunta repiten el modelo que Copilot eligió en el primero. */
export function pinAutoChoice(chain: string[], chosen: unknown): string[] {
  if (chain[0] !== AUTO_MODEL) return chain;
  const model = typeof chosen === 'string' ? chosen.trim() : '';
  return model && model !== AUTO_MODEL ? [model, AUTO_MODEL] : [AUTO_MODEL];
}

/** La conexión directa no sabe elegir: con «Automático» usa el modelo más liviano de la cuenta. */
export async function withoutAuto(token: string, chain: string[]): Promise<string[]> {
  if (!chain.includes(AUTO_MODEL)) return chain;
  const concrete = chain.filter((model) => model !== AUTO_MODEL);
  if (concrete.length) return concrete;
  const { models } = await listGithubModels(token);
  const light = models.find((model) => model.category === 'lightweight') ?? models[0];
  if (!light) throw new ApiError(409, 'Elige un modelo en Configuración: «Automático» no está disponible ahora.');
  return [light.id];
}

/** Cadena de modelos: el pedido por la etapa y el de la conexión. Solo si no hay ninguno se usa el histórico gpt-4o. */
export function buildModelChain(requested: unknown, selected: string | null | undefined): string[] {
  const chain: string[] = [];
  for (const id of [requested, selected]) {
    const value = String(id || '').trim();
    if (value && !chain.some((c) => c.toLowerCase() === value.toLowerCase())) chain.push(value);
  }
  return chain.length ? chain : ['gpt-4o'];
}

/** ¿El error del proveedor significa "este modelo no sirve para tu cuenta"? (se prueba el siguiente). */
export function isModelUnavailableError(status: number, message: string): boolean {
  if (status === 404) return true;
  if (status === 400 || status === 403 || status === 502) {
    return /model|not supported|not available|no disponible|unsupported/i.test(message || '');
  }
  return false;
}
