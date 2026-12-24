import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable, firstValueFrom } from 'rxjs';
import { AiProvidersService } from './ai-providers.service';
import { AzureReposService } from '@infrastructure/driven-adapters/integrations/azure-repos.service';
import { SessionService } from '@core/auth/session.service';
import { TRANSIENT_RETRY_DELAYS_MS, isTransientError } from '../services/transient-retry';
import { readChatStream, streamText } from './chat-stream';
import {
  CodeAgentEvent,
  CodeExplorationInput,
  ExtraCodeTarget,
  WorkItemChangeGroup,
  WorkItemChanges,
  changeGroupKey,
} from '@domain/models/code-agent.model';
import { AiQuotaError, isQuotaError } from './ai-quota';
import { AiUsageMeter } from './ai-usage-meter.service';
import { ChatMessage, CodeAgentGateway, CodeAgentRunner, LlmUsage } from './code-agent-runner';
import type { AutoChoice } from './code-agent-types';
import { ForcedToolMemory } from './forced-tool-memory';
import { API, apiUrl } from '@core/http/api-config';
import { OwnApiFetch } from '@core/http/own-api-fetch';

/** Error del proveedor de IA (HttpErrorResponse, Error o el cuerpo de error del backend). */
interface AiErrorLike {
  status?: number;
  message?: string;
  userMessage?: string;
  error?: { message?: string; userMessage?: string; technicalDetails?: string };
}

/** Respuesta de chat completions (formato OpenAI) del backend. */
interface ChatCompletionResponse {
  model?: string;
  usage?: LlmUsage;
  choices?: { message?: ChatMessage }[];
}

/**
 * Agente autónomo (acotado) que explora el código de la HU en Azure Repos y
 * devuelve un "Contexto técnico" para complementar la generación de escenarios.
 *
 * La lógica del agente vive en CodeAgentRunner (sin dependencias de Angular);
 * este servicio conecta los proveedores de IA y el backend de Azure Repos.
 * Cada exploración analiza el código actual: no se reutilizan contextos guardados. El ciclo LLM ↔ herramientas corre en el navegador: cada paso es un
 * request corto, así ninguna función de Vercel se acerca a su maxDuration.
 */
@Injectable({
  providedIn: 'root',
})
export class CodeExplorerAgentService {
  private http = inject(HttpClient);
  private providersService = inject(AiProvidersService);
  private azureRepos = inject(AzureReposService);
  private readonly session = inject(SessionService);
  private usageMeter = inject(AiUsageMeter);
  private ownApi = inject(OwnApiFetch);

  explore(input: CodeExplorationInput): Observable<CodeAgentEvent> {
    return new Observable<CodeAgentEvent>((observer) => {
      let cancelled = false;

      this.run(
        input,
        (event) => {
          if (!cancelled) observer.next(event);
        },
        () => cancelled,
      )
        .then(() => {
          if (!cancelled) observer.complete();
        })
        .catch((error) => {
          if (!cancelled) observer.error(error);
        });

      return () => {
        cancelled = true;
      };
    });
  }

  private async run(
    input: CodeExplorationInput,
    emit: (event: CodeAgentEvent) => void,
    isCancelled: () => boolean,
  ): Promise<void> {
    const providerId = input.providerId || this.providersService.getActiveProviderId();
    if (providerId === 'gemini') {
      throw new Error('El agente de código requiere DeepSeek o GitHub Models como proveedor activo.');
    }

    const gateway = this.createGateway(input, emit, providerId);
    const result = await new CodeAgentRunner(gateway).run(input, emit, isCancelled);
    if (!result || isCancelled()) return;

    const seconds = Math.round(result.stats.durationMs / 1000);
    emit({
      type: 'done',
      message: `Contexto técnico listo (${result.filesReviewed.length} archivo(s) revisados, ${result.stats.llmCalls} paso(s) de IA, ${seconds}s).`,
      context: result.context,
      filesReviewed: result.filesReviewed,
    });
  }

  /**
   * Acceso a la IA y a los repos de la HU para un CodeAgentRunner (exploración del generador
   * o agente de preguntas de la HU).
   */
  createGateway(
    input: CodeExplorationInput,
    emit: (event: CodeAgentEvent) => void,
    providerId: string,
  ): CodeAgentGateway {
    // Los cambios de la HU se consultan una sola vez.
    // Los repos que el usuario desmarcó no se analizan.
    const excluded = new Set(input.excludedGroups || []);
    let workItemChanges: Promise<WorkItemChanges> | null = null;
    const extraTargets = input.extraTargets || [];
    const getWorkItemChanges = (workItemId: number) =>
      (workItemChanges ??= (async () => {
        // Cambios vinculados a la HU (menos los repos desmarcados) + ramas que el usuario agregó.
        let changes: WorkItemChanges = { workItemId, groups: [] };
        try {
          changes = await firstValueFrom(this.azureRepos.getWorkItemChanges(workItemId));
        } catch (error) {
          if (!extraTargets.length) throw error;
          emit({
            type: 'tool',
            message: '⚠️ No se pudieron leer los PRs de la HU; se analizan solo las ramas agregadas.',
          });
        }
        const groups = input.ignoreWorkItemGroups
          ? []
          : changes.groups.filter((group) => !excluded.has(changeGroupKey(group)));
        const extraGroups = await this.buildExtraGroups(extraTargets, emit);
        return { ...changes, groups: [...groups, ...extraGroups] };
      })());

    const auto: AutoChoice = {};
    return {
      llm: (messages, options) =>
        this.callLlm(providerId, messages, options.tools, options.forceFinish, options.finishTool, { auto }),
      getWorkItemChanges,
      getTree: (ref, scopePath) => firstValueFrom(this.azureRepos.getTree(ref, scopePath)),
      readFiles: (ref, files) => firstValueFrom(this.azureRepos.readFiles(ref, files)),
      search: (ref, terms, paths) => firstValueFrom(this.azureRepos.search(ref, terms, paths)),
      searchLimits: () => this.azureRepos.searchLimits(),
      getBranchDiff: (ref, baseBranch) => firstValueFrom(this.azureRepos.getBranchDiff(ref, baseBranch)),
      getFileDiff: (ref, change, baseCommit, targetCommit, segments) =>
        firstValueFrom(this.azureRepos.getFileDiff(ref, change, baseCommit, targetCommit, segments)),
      searchApp: (projectId, repoPrefixes, terms) =>
        firstValueFrom(this.azureRepos.searchApplication(projectId, repoPrefixes, terms)),
    };
  }

  /** Proveedor de IA activo para los agentes (Gemini no soporta herramientas). */
  agentProviderId(forced?: string): string {
    const providerId = forced || this.providersService.getActiveProviderId();
    if (providerId === 'gemini')
      throw new Error('Los agentes requieren DeepSeek o GitHub Models como proveedor activo.');
    return providerId;
  }

  /** Llamada con herramientas; forceTool obliga a llamar a esa herramienta. */
  callAgentLlm(
    providerId: string,
    messages: ChatMessage[],
    tools: unknown[],
    forceTool?: string,
    options: LlmOptions = {},
  ): Promise<{ message: ChatMessage; usage?: LlmUsage }> {
    return this.callLlm(providerId, messages, tools, !!forceTool, forceTool || 'finish', options);
  }

  /** Tope de seguridad de archivos por rama agregada; el recorte por relevancia lo hace el agente. */
  private static readonly MAX_EXTRA_FILES = 400;

  /**
   * Convierte cada rama agregada a mano en un grupo de cambios igual a los de la
   * HU: sus archivos son los que la rama modificó desde que salió de la principal.
   */
  private async buildExtraGroups(
    targets: ExtraCodeTarget[],
    emit: (event: CodeAgentEvent) => void,
  ): Promise<WorkItemChangeGroup[]> {
    const groups = await Promise.all(
      targets.map(async (target): Promise<WorkItemChangeGroup | null> => {
        const label = `${target.repositoryName}:${target.branch}`;
        try {
          emit({ type: 'progress', message: `Comparando ${label} contra ${target.baseBranch}…` });
          const diff = await firstValueFrom(
            this.azureRepos.getBranchDiff(
              { project: target.project, repositoryId: target.repositoryId, branch: target.branch },
              target.baseBranch,
            ),
          );
          if (!diff.commonCommit || !diff.targetCommit || !diff.changes.length) {
            emit({
              type: 'tool',
              message: `⚠️ ${label} no tiene cambios propios respecto a ${target.baseBranch}: se omite.`,
            });
            return null;
          }
          const max = CodeExplorerAgentService.MAX_EXTRA_FILES;
          const changes = diff.changes.slice(0, max);
          if (diff.changes.length > max) {
            emit({
              type: 'tool',
              message: `⚠️ ${label} modificó ${diff.changes.length} archivos; se consideran los primeros ${max}.`,
            });
          }
          return {
            kind: 'branch',
            projectId: target.project,
            repositoryId: target.repositoryId,
            repositoryName: target.repositoryName,
            targetBranch: target.branch,
            sourceBranches: [target.branch],
            prs: [],
            commits: [],
            lastDate: null,
            lastCommit: diff.targetCommit,
            alsoMergedInto: [],
            files: changes.map((change) => ({
              path: change.path,
              changeType: change.changeType,
              baseCommit: diff.commonCommit as string,
              targetCommit: diff.targetCommit as string,
            })),
          };
        } catch (caught) {
          const error = caught as AiErrorLike | null | undefined;
          emit({
            type: 'tool',
            message: `⚠️ No se pudo leer ${label}: ${error?.error?.message || error?.message || 'error'}.`,
          });
          return null;
        }
      }),
    );
    return groups.filter((group): group is WorkItemChangeGroup => !!group);
  }

  // ---------------------------------------------------------------------------
  // LLM (proveedores actuales con tool calling)
  // ---------------------------------------------------------------------------

  /** Llamada de texto sin herramientas con el proveedor activo (p. ej. normalizar criterios). */
  async complete(messages: ChatMessage[], forcedProviderId?: string): Promise<string> {
    const providerId = forcedProviderId || this.providersService.getActiveProviderId();
    if (providerId === 'gemini') throw new Error('Se requiere DeepSeek o GitHub Models como proveedor activo.');
    const { message } = await this.callLlm(providerId, messages, [], false);
    return message.content || '';
  }

  /**
   * Igual que callAgentLlm pero en streaming: onText recibe el texto de la respuesta mientras se escribe.
   * Sin reintentos propios: si falla, quien llama repite con callAgentLlm (que sí reintenta y se adapta),
   * salvo cupo agotado o tiempo agotado en Copilot.
   */
  async streamAgentLlm(
    providerId: string,
    messages: ChatMessage[],
    tools: unknown[],
    forceTool: string | undefined,
    options: LlmOptions,
    onText: (text: string) => void,
  ): Promise<{ message: ChatMessage; usage?: LlmUsage; truncated?: boolean }> {
    let force = !!forceTool && tools.length > 0;
    let sent = messages;
    if (force && this.forcedToolUnsupported.has(providerId)) {
      sent = [
        ...messages,
        { role: 'user', content: `Responde ahora llamando a la herramienta \`${forceTool}\`.` } as ChatMessage,
      ];
      force = false;
    }
    const common = {
      messages: sent,
      ...(tools.length
        ? { tools, tool_choice: force ? { type: 'function', function: { name: forceTool } } : 'auto' }
        : {}),
      temperature: 0,
      max_tokens: 8000,
      stream: true,
      stream_options: { include_usage: true },
    };
    const github = providerId === 'github-models';
    const body: unknown = github
      ? forCopilot(common, options)
      : {
          action: 'codeAgent',
          payload: {
            model: 'deepseek-flash',
            thinking: { type: options.thinking ? 'enabled' : 'disabled' },
            ...common,
          },
        };
    const response = await this.ownApi.request(github ? API.ai.githubModelsChat : API.ai.deepseek, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      auth: github ? 'required' : 'optional',
    });
    if (!response.ok || !response.body) {
      const error: AiErrorLike | null = await response.json().catch(() => ({}));
      const detail = error?.userMessage || error?.error?.message || error?.message;
      if (response.status === 429) throw new AiQuotaError(detail);
      if (force && isForcedToolUnsupported({ error: { message: detail } })) {
        this.forcedToolUnsupported.add(providerId);
        return this.streamAgentLlm(providerId, messages, tools, forceTool, options, onText);
      }
      throw Object.assign(new Error(detail || `HTTP ${response.status}`), { status: response.status, error });
    }
    const result = await readChatStream(streamText(response.body), onText);
    keepChoice(options.auto, result.usage);
    if (providerId === 'github-models') {
      this.usageMeter.recordResponse('code-agent', result.model, result.usage, {
        promptText: messages.map((m) => String(m.content || '')).join('\n'),
        completionText: String(result.message.content || ''),
      });
    }
    return { message: result.message, usage: result.usage, truncated: result.truncated };
  }

  /** Proveedores cuyo modelo rechazó tool_choice forzado. */
  private readonly forcedToolUnsupported = new ForcedToolMemory();

  private async callLlm(
    providerId: string | null,
    messages: ChatMessage[],
    tools: unknown[],
    forceFinish: boolean,
    finishTool: string = 'finish',
    options: LlmOptions = {},
  ): Promise<{ message: ChatMessage; usage?: LlmUsage }> {
    if (forceFinish && tools.length && this.forcedToolUnsupported.has(providerId)) {
      messages = [
        ...messages,
        { role: 'user', content: `Responde ahora llamando a la herramienta \`${finishTool}\`.` } as ChatMessage,
      ];
      forceFinish = false;
    }
    const common = {
      messages,
      // Sin herramientas (juez): respuesta en texto.
      ...(tools.length
        ? {
            tools,
            // Al agotar el presupuesto se obliga a llamar a finish.
            tool_choice: forceFinish ? { type: 'function', function: { name: finishTool } } : 'auto',
          }
        : {}),
      // Determinista: el mismo código y la misma HU deben producir la misma matriz.
      temperature: 0,
      // El contexto final (finish) ronda 3-4k tokens: con 4000 se truncaba y el agente repetía la síntesis.
      max_tokens: 8000,
    };

    const attempts = TRANSIENT_RETRY_DELAYS_MS.length + 1;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        let response: ChatCompletionResponse | null;
        if (providerId === 'github-models') {
          const headers = await this.buildAuthHeaders();
          response = await firstValueFrom(
            this.http.post<ChatCompletionResponse>(apiUrl(API.ai.githubModelsChat), forCopilot(common, options), {
              headers,
            }),
          );
          this.usageMeter.recordResponse(tools.length ? 'code-agent' : 'complete', response?.model, response?.usage, {
            promptText: messages.map((m) => String(m.content || '')).join('\n'),
            completionText: String(response?.choices?.[0]?.message?.content || ''),
          });
        } else {
          response = await firstValueFrom(
            this.http.post<ChatCompletionResponse>(apiUrl(API.ai.deepseek), {
              action: 'codeAgent',
              // Razonan los chats de los agentes; el generador no (límite de 60 s de Vercel).
              payload: {
                model: 'deepseek-flash',
                thinking: { type: options.thinking ? 'enabled' : 'disabled' },
                ...common,
              },
            }),
          );
        }

        const message = response?.choices?.[0]?.message;
        if (!message) throw new Error('Respuesta vacía del proveedor de IA.');
        keepChoice(options.auto, response?.usage);
        return { message: message as ChatMessage, usage: response?.usage };
      } catch (caught) {
        const error = caught as AiErrorLike | null | undefined;
        if (isQuotaError(error)) {
          throw new AiQuotaError(error?.error?.userMessage || error?.error?.message);
        }
        // Algunos modelos (p. ej. con razonamiento) no aceptan forzar una herramienta:
        // se repite en modo auto pidiéndole en el mensaje que la use.
        if (forceFinish && tools.length && isForcedToolUnsupported(error)) {
          this.forcedToolUnsupported.add(providerId);
          return this.callLlm(
            providerId,
            [
              ...messages,
              { role: 'user', content: `Responde ahora llamando a la herramienta \`${finishTool}\`.` } as ChatMessage,
            ],
            tools,
            false,
            finishTool,
            options,
          );
        }
        // Con razonamiento, un timeout no se arregla reintentando igual: quien llama repite sin thinking.
        if (options.thinking && providerId !== 'github-models' && isTimeoutError(error)) {
          throw Object.assign(new Error('El modelo con razonamiento excedió el tiempo de la función.'), {
            thinkingTimeout: true,
          });
        }
        // "Failed to fetch" (status 0) suele ser un corte momentáneo: se reintenta sin perder la exploración.
        if (attempt < attempts && isTransientError(error) && !isCopilotTimeout(providerId, error)) {
          await new Promise((resolve) => setTimeout(resolve, TRANSIENT_RETRY_DELAYS_MS[attempt - 1]));
          continue;
        }
        if (isTransientError(error) && Number(error?.status) === 0) {
          throw new Error(
            `Se perdió la conexión con el proveedor de IA (${attempts} intentos). Revisa tu red o VPN y vuelve a explorar.`,
          );
        }
        const detail = error?.error?.userMessage || error?.error?.message || error?.message;
        // Conserva el código (p. ej. 504): quien llama decide con él si insistir sirve de algo.
        throw Object.assign(new Error(detail || 'Error al consultar el proveedor de IA.'), { status: error?.status });
      }
    }
    throw new Error('Error al consultar el proveedor de IA.');
  }

  private async buildAuthHeaders(): Promise<HttpHeaders> {
    return this.session.authHeaders();
  }
}

/** Opciones de una llamada de los agentes. */
interface LlmOptions {
  /** Solo DeepSeek: razona antes de responder. */
  thinking?: boolean;
  /** Con Copilot en «Automático»: el modelo de la pregunta en curso. */
  auto?: AutoChoice;
}

/** Lo que solo entiende Copilot: el modelo ya elegido por «Automático». El esfuerzo lo pone el servidor. */
function forCopilot<T extends object>(body: T, { auto }: LlmOptions) {
  return {
    ...body,
    ...(auto?.model ? { auto_model: auto.model } : {}),
  };
}

/** Guarda el modelo que eligió Copilot para que toda la pregunta la responda el mismo. */
function keepChoice(auto: AutoChoice | undefined, usage: LlmUsage | undefined): void {
  if (auto && usage?.auto_model) auto.model = usage.auto_model;
}

/** La función de Vercel o el proveedor cortaron por tiempo. */
export function isTimeoutError(caught: unknown): boolean {
  const error = caught as AiErrorLike | null | undefined;
  const status = Number(error?.status ?? -1);
  const text = [error?.error?.userMessage, error?.error?.message, error?.error?.technicalDetails, error?.message]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return status === 504 || /timeout|timed out|function_invocation_timeout|tiempo de espera/.test(text);
}

/** Copilot agotó el tiempo razonando: repetir lo mismo gasta los mismos créditos y vuelve a fallar. */
export function isCopilotTimeout(providerId: string | null, error: unknown): boolean {
  return providerId === 'github-models' && isTimeoutError(error);
}

/** El proveedor rechazó tool_choice forzado (el modelo solo admite 'auto'). */
export function isForcedToolUnsupported(caught: unknown): boolean {
  const error = caught as AiErrorLike | null | undefined;
  const text = [error?.error?.userMessage, error?.error?.message, error?.message]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return text.includes('tool_choice') && /not supported|unsupported|no soport/.test(text);
}
