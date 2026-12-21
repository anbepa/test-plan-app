import type { ContextSource } from '@shared/models/code-agent.model';
import { Injectable, NgZone, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { from, Observable, of } from 'rxjs';
import { map, switchMap, tap } from 'rxjs/operators';
import { PROMPTS } from '../config/prompts.config';
import { DetailedTestCase, HUData } from '@shared/models/hu-data.model';
import {
  AiJsonObject,
  GeminiParserService,
  PartialParseResult,
  RawAiTestCase,
  RawAiTestStep,
} from './gemini-parser.service';
import { SessionService } from '@core/auth/session.service';
import { StreamEvent } from './deepseek-client.service';
import { AiUsageMeter } from './ai-usage-meter.service';
import type { LlmUsage } from './code-agent-runner';
import { API, apiUrl } from '@core/http/api-config';
import { OwnApiFetch } from '@core/http/own-api-fetch';

/** Respuesta (OpenAI-compatible) del backend de chat de GitHub Models. */
interface GitHubModelsChatResponse {
  model?: string;
  usage?: LlmUsage | null;
  choices?: { message?: { content?: string | null }; finish_reason?: string | null }[];
  [key: string]: unknown;
}

/** Cuerpo de error devuelto por el backend al fallar la llamada en stream. */
interface GitHubModelsErrorBody {
  message?: string;
  [key: string]: unknown;
}

/**
 * Servicio de generación/refinamiento de casos usando GitHub Models (Copilot).
 *
 * Implementa la MISMA interfaz pública que DeepSeekService, de modo que
 * AiUnifiedService puede intercambiarlos de forma transparente. Todas las
 * llamadas van al backend propio `/api/integrations/github-models/chat`,
 * que resuelve el token del vault y el modelo seleccionado por el usuario.
 *
 * No implementa streaming (primera versión); las variantes ...Stream se
 * mantienen en DeepSeek. Si esta ruta falla, AiUnifiedService aplica el
 * fallback automático a DeepSeek.
 */
@Injectable({
  providedIn: 'root',
})
export class GitHubModelsService {
  private http = inject(HttpClient);
  private parserService = inject(GeminiParserService);
  private readonly session = inject(SessionService);
  private ngZone = inject(NgZone);
  private usageMeter = inject(AiUsageMeter);
  private ownApi = inject(OwnApiFetch);

  private readonly chatUrl = apiUrl(API.ai.githubModelsChat);
  private readonly MAX_CONTINUATIONS = 2;
  // Límite de tokens por request. Con streaming (SSE) la conexión se mantiene
  // viva enviando tokens en tiempo real, así que no hay 504 aunque la respuesta
  // sea larga; se puede usar un límite alto como en DeepSeek.
  private readonly MAX_GEN_TOKENS = 8000;

  // ---- Infra HTTP -------------------------------------------------------
  private getContentFromResponse(response: GitHubModelsChatResponse | null | undefined): string {
    return response?.choices?.[0]?.message?.content || '';
  }

  /** Llama al endpoint de chat de GitHub Models con auth de Supabase. */
  private callChat(
    payload: {
      messages: { role: 'user' | 'system' | 'assistant'; content: string }[];
      temperature?: number;
      max_tokens?: number;
      response_format?: { type: 'json_object' | 'text' };
    },
    label: string = 'chat',
  ): Observable<GitHubModelsChatResponse> {
    const body = payload;
    return from(this.buildAuthHeaders()).pipe(
      switchMap((headers) => this.http.post<GitHubModelsChatResponse>(this.chatUrl, body, { headers })),
      tap((response) =>
        this.usageMeter.recordResponse(label, response?.model, response?.usage, {
          promptText: payload.messages.map((m) => m.content).join('\n'),
          completionText: this.getContentFromResponse(response),
        }),
      ),
    );
  }

  private async buildAuthHeaders(): Promise<HttpHeaders> {
    return this.session.authHeaders();
  }

  /** Obtiene un access_token de Supabase válido (refrescando si hace falta). */
  private async getAccessToken(): Promise<string> {
    return this.session.requireAccessToken();
  }

  /**
   * Llama al backend de GitHub Models en modo STREAM (SSE) y emite StreamEvent
   * a medida que llegan los tokens. Mismo contrato que DeepSeek.callDeepSeekStream:
   * el último evento tiene done=true con el contenido acumulado.
   */
  private callChatStream(
    payload: {
      messages: { role: 'user' | 'system' | 'assistant'; content: string }[];
      temperature?: number;
      max_tokens?: number;
      response_format?: { type: 'json_object' | 'text' };
    },
    label: string = 'chat-stream',
  ): Observable<StreamEvent> {
    return new Observable<StreamEvent>((observer) => {
      let accContent = '';
      let streamUsage: LlmUsage | null = null;
      let streamModel: string | undefined;
      let pendingEmit = false;
      const scheduleEmit = (done: boolean) => {
        if (done) {
          this.ngZone.run(() => {
            observer.next({ reasoning: '', content: accContent, done: true });
            observer.complete();
          });
          return;
        }
        if (!pendingEmit) {
          pendingEmit = true;
          setTimeout(() => {
            pendingEmit = false;
            this.ngZone.run(() => {
              observer.next({ reasoning: '', content: accContent, done: false });
            });
          }, 80);
        }
      };

      (async () => {
        let response: Response;
        try {
          response = await this.ownApi.request(API.ai.githubModelsChat, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...payload, stream: true }),
          });
        } catch (err) {
          this.ngZone.run(() => observer.error(err));
          return;
        }

        if (!response.ok) {
          let errBody: GitHubModelsErrorBody = {};
          try {
            errBody = await response.json();
          } catch {
            /* noop */
          }
          this.ngZone.run(() =>
            observer.error({
              userMessage: errBody?.message || `Error ${response.status} al llamar GitHub Models`,
              technicalDetails: JSON.stringify(errBody),
            }),
          );
          return;
        }

        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let streamError: string | null = null;

        const processLine = (line: string) => {
          if (!line.startsWith('data: ')) return;
          const data = line.slice(6).trim();
          if (data === '[DONE]') return;
          try {
            const parsed = JSON.parse(data);
            if (parsed?.error) {
              streamError = parsed?.message || parsed?.error?.message || 'Error del proveedor durante el stream';
              return;
            }
            if (parsed?.usage) streamUsage = parsed.usage;
            if (parsed?.model) streamModel = parsed.model;
            const delta = parsed?.choices?.[0]?.delta;
            const contentToken: string = delta?.content != null && delta.content !== '' ? delta.content : '';
            if (contentToken) {
              accContent += contentToken;
              scheduleEmit(false);
            }
          } catch {
            /* JSON incompleto, ignorar */
          }
        };

        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const line of lines) {
              const trimmed = line.trim();
              if (trimmed) processLine(trimmed);
            }
          }
          if (buffer.trim()) processLine(buffer.trim());
        } catch (err) {
          this.ngZone.run(() => observer.error(err));
          return;
        }

        pendingEmit = false;

        if (streamError) {
          this.ngZone.run(() =>
            observer.error({
              userMessage: 'La generación se interrumpió antes de finalizar. Intenta nuevamente.',
              technicalDetails: streamError,
            }),
          );
          return;
        }

        if (!accContent.trim()) {
          this.ngZone.run(() =>
            observer.error({
              userMessage: 'La respuesta llegó incompleta. Vuelve a intentar la generación.',
              technicalDetails: 'El stream no devolvió contenido.',
            }),
          );
          return;
        }

        this.usageMeter.recordResponse(label, streamModel, streamUsage, {
          promptText: payload.messages.map((m) => m.content).join('\n'),
          completionText: accContent,
        });
        scheduleEmit(true);
      })();
    });
  }

  /** Generación de casos en modo STREAM (SSE). */
  public generateTestCasesSmartStream(
    description: string,
    acceptanceCriteria: string,
    technique: string,
    userRequest: string = '',
    codeContext: string = '',
    contextSource: ContextSource = 'criteria',
    cacheFriendly: boolean = false,
  ): Observable<StreamEvent> {
    const promptText = PROMPTS.DIRECT_GENERATION_PROMPT(
      description,
      acceptanceCriteria,
      technique,
      userRequest,
      codeContext,
      contextSource,
      cacheFriendly,
    );
    return this.callChatStream(
      {
        messages: [{ role: 'user', content: promptText }],
        // Con contexto de código la matriz debe ser estable entre corridas.
        temperature: codeContext.trim() ? 0.2 : 0.5,
        max_tokens: this.MAX_GEN_TOKENS,
      },
      'generateTestCasesSmartStream',
    );
  }

  /** Refinamiento de casos en modo STREAM (SSE). */
  public refineTestCasesDirectStream(
    originalHuInput: HUData['originalInput'],
    editedTestCases: DetailedTestCase[],
    newTechnique: string,
    userReanalysisContext: string,
  ): Observable<StreamEvent> {
    const currentCasesStr = JSON.stringify(editedTestCases, null, 2);
    const originalReqStr = `HU: ${originalHuInput.description}\nCA: ${originalHuInput.acceptanceCriteria}`;
    const promptText = PROMPTS.DIRECT_REFINE_PROMPT(
      originalReqStr,
      currentCasesStr,
      userReanalysisContext,
      newTechnique,
      originalHuInput.codeContext,
      originalHuInput.contextSource,
    );
    return this.callChatStream(
      {
        messages: [{ role: 'user', content: promptText }],
        temperature: 0.3,
        max_tokens: this.MAX_GEN_TOKENS,
      },
      'refineTestCasesDirectStream',
    );
  }

  /** Llamada de texto libre con Copilot . */
  public completeText(
    messages: { role: 'user' | 'system' | 'assistant'; content: string }[],
    options: { temperature?: number; max_tokens?: number; json?: boolean; label?: string } = {},
  ): Observable<string> {
    return this.callChat(
      {
        messages,
        temperature: options.temperature ?? 0,
        max_tokens: options.max_tokens ?? 2000,
        ...(options.json ? { response_format: { type: 'json_object' as const } } : {}),
      },
      options.label || 'completeText',
    ).pipe(map((response) => this.getContentFromResponse(response).trim()));
  }

  // ---- API pública (igual que DeepSeekService) --------------------------

  public generateTestPlanSections(description: string, acceptanceCriteria: string): Observable<string> {
    const promptText = PROMPTS.SCOPE(description, acceptanceCriteria);
    return this.callChat(
      {
        messages: [{ role: 'user', content: promptText }],
        temperature: 0.3,
        max_tokens: 250,
      },
      'generateTestPlanSections',
    ).pipe(
      map((response) => {
        const textContent = this.getContentFromResponse(response).trim();
        return textContent.split('\n').slice(0, 4).join('\n');
      }),
    );
  }

  public generateEnhancedStaticSectionContent(
    sectionName: string,
    existingContent: string,
    huSummary: string,
    huCount: number = 1,
  ): Observable<string> {
    const promptText = PROMPTS.STATIC_SECTION_ENHANCEMENT(sectionName, existingContent, huSummary, huCount);
    return this.callChat(
      {
        messages: [{ role: 'user', content: promptText }],
        temperature: 0.2,
        max_tokens: 2500,
      },
      'generateEnhancedStaticSectionContent',
    ).pipe(
      map((response) => {
        const content = this.getContentFromResponse(response).trim();
        if (!content) {
          const finishReason = response?.choices?.[0]?.finish_reason || 'desconocido';
          throw {
            userMessage: 'La IA no devolvió contenido para la sección. Vuelve a intentarlo.',
            technicalDetails: `content vacío (finish_reason=${finishReason})`,
          };
        }
        return content;
      }),
    );
  }

  public generateRiskStrategy(
    huSummary: string,
    availableScenarios: string[],
    huCount: number = 1,
    previousRisks: string[] = [],
  ): Observable<AiJsonObject> {
    const promptText = PROMPTS.RISK_STRATEGY_PROMPT(huSummary, availableScenarios, previousRisks, huCount);
    return this.callChat(
      {
        messages: [{ role: 'user', content: promptText }],
        temperature: 0.35,
        max_tokens: 4000,
        response_format: { type: 'json_object' },
      },
      'generateRiskStrategy',
    ).pipe(
      map((response) => {
        const textContent = this.getContentFromResponse(response).trim();
        if (!textContent) {
          throw new Error('La IA no devolvió contenido JSON en la respuesta.');
        }
        return this.parserService.cleanAndParseJSON(textContent);
      }),
    );
  }

  public generateTestCasesDirect(
    description: string,
    acceptanceCriteria: string,
    technique: string,
    userRequest: string = '',
  ): Observable<AiJsonObject> {
    const promptText = PROMPTS.DIRECT_GENERATION_PROMPT(description, acceptanceCriteria, technique, userRequest);
    return this.callChat(
      {
        messages: [{ role: 'user', content: promptText }],
        temperature: 0.5,
        max_tokens: this.MAX_GEN_TOKENS,
      },
      'generateTestCasesDirect',
    ).pipe(
      map((response) => {
        const textContent = this.getContentFromResponse(response).trim();
        const finalJSON = this.parserService.cleanAndParseJSON(textContent);
        if (finalJSON && Array.isArray(finalJSON.testCases)) {
          finalJSON.testCases = finalJSON.testCases.map((tc: RawAiTestCase) => ({
            ...tc,
            steps: Array.isArray(tc.steps)
              ? tc.steps.filter(
                  (step: RawAiTestStep | null) => step && typeof step.accion === 'string' && step.accion.trim() !== '',
                )
              : [],
          }));
        }
        return finalJSON;
      }),
    );
  }

  public generateTestCasesSmart(
    description: string,
    acceptanceCriteria: string,
    technique: string,
    userRequest: string = '',
  ): Observable<AiJsonObject> {
    const promptText = PROMPTS.DIRECT_GENERATION_PROMPT(description, acceptanceCriteria, technique, userRequest);
    return this.callChat(
      {
        messages: [{ role: 'user', content: promptText }],
        temperature: 0.5,
        max_tokens: this.MAX_GEN_TOKENS,
      },
      'generateTestCasesSmart',
    ).pipe(
      switchMap((response) => {
        const textContent = this.getContentFromResponse(response).trim();
        const result: PartialParseResult = this.parserService.cleanAndParseJSONWithMeta(textContent);

        if (result.parsed && Array.isArray(result.parsed.testCases)) {
          result.parsed.testCases = result.parsed.testCases.map((tc: RawAiTestCase) => ({
            ...tc,
            steps: Array.isArray(tc.steps)
              ? tc.steps.filter(
                  (step: RawAiTestStep | null) => step && typeof step.accion === 'string' && step.accion.trim() !== '',
                )
              : [],
          }));
        }

        if (result.possiblyTruncated && result.completedTestCaseCount > 0) {
          return this.continueGeneration(description, acceptanceCriteria, technique, result.parsed, 0);
        }
        return of(result.parsed);
      }),
    );
  }

  private continueGeneration(
    description: string,
    acceptanceCriteria: string,
    technique: string,
    accumulatedResult: AiJsonObject,
    continuationCount: number,
  ): Observable<AiJsonObject> {
    if (continuationCount >= this.MAX_CONTINUATIONS) {
      return of(accumulatedResult);
    }

    const currentCasesJson = JSON.stringify(accumulatedResult.testCases || [], null, 2);
    const userRequest = `Agrega los casos de prueba que faltan para completar la cobertura`;
    const promptText = PROMPTS.DIRECT_REFINE_PROMPT(
      `Descripción: ${description}\nCriterios: ${acceptanceCriteria}`,
      currentCasesJson,
      userRequest,
      technique,
    );

    return this.callChat(
      {
        messages: [{ role: 'user', content: promptText }],
        temperature: 0.3,
        max_tokens: this.MAX_GEN_TOKENS,
      },
      'generateTestCasesSmart',
    ).pipe(
      switchMap((response) => {
        const textContent = this.getContentFromResponse(response).trim();
        const continuationResult = this.parserService.cleanAndParseJSONWithMeta(textContent);
        const newTestCases = continuationResult.parsed?.testCases || [];

        if (newTestCases.length === 0) {
          return of(accumulatedResult);
        }

        const cleanedNewCases = newTestCases.map((tc: RawAiTestCase) => ({
          ...tc,
          steps: Array.isArray(tc.steps)
            ? tc.steps.filter(
                (step: RawAiTestStep | null) => step && typeof step.accion === 'string' && step.accion.trim() !== '',
              )
            : [],
        }));

        accumulatedResult.testCases = [...accumulatedResult.testCases!, ...cleanedNewCases];

        if (continuationResult.possiblyTruncated && cleanedNewCases.length > 0) {
          return this.continueGeneration(
            description,
            acceptanceCriteria,
            technique,
            accumulatedResult,
            continuationCount + 1,
          );
        }
        return of(accumulatedResult);
      }),
    );
  }

  public refineTestCasesDirect(
    originalHuInput: HUData['originalInput'],
    editedTestCases: DetailedTestCase[],
    newTechnique: string,
    userReanalysisContext: string,
  ): Observable<AiJsonObject> {
    const currentCasesStr = JSON.stringify(editedTestCases, null, 2);
    const originalReqStr = `HU: ${originalHuInput.description}\nCA: ${originalHuInput.acceptanceCriteria}`;
    const promptText = PROMPTS.DIRECT_REFINE_PROMPT(
      originalReqStr,
      currentCasesStr,
      userReanalysisContext,
      newTechnique,
      originalHuInput.codeContext,
      originalHuInput.contextSource,
    );

    return this.callChat(
      {
        messages: [{ role: 'user', content: promptText }],
        temperature: 0.3,
        max_tokens: this.MAX_GEN_TOKENS,
      },
      'refineTestCasesDirect',
    ).pipe(
      map((response) => {
        const textContent = this.getContentFromResponse(response).trim();
        return this.parserService.cleanAndParseJSON(textContent);
      }),
    );
  }
}
