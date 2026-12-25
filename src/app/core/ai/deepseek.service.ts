import type { ContextSource } from '@domain/models/code-agent.model';
import { Injectable, inject } from '@angular/core';
import { Observable, of } from 'rxjs';
import { map, switchMap } from 'rxjs/operators';
import { PROMPTS } from '../config/prompts.config';
import { DetailedTestCase, HUData } from '@domain/models/hu-data.model';
import { DeepSeekClientService, DeepSeekRequest, DeepSeekResponse, StreamEvent } from './deepseek-client.service';
import { AiJsonObject, GeminiParserService } from './gemini-parser.service';
import { logWarning } from '@shared/utils/log-error';

@Injectable({
  providedIn: 'root',
})
export class DeepSeekService {
  private deepSeekClient = inject(DeepSeekClientService);
  private parserService = inject(GeminiParserService);
  /**
   * Modelo usado en generación/refinamiento por streaming.
   * Vercel Hobby limita cada función serverless a 60s. Usamos 'deepseek-flash' en modo
   * non-thinking (ver PROMPTS/parámetros) para evitar que el razonamiento interno (CoT)
   * supere ese límite y corte el stream antes de emitir el JSON final.
   */
  private readonly STREAM_MODEL = 'deepseek-flash';
  /** Tope de tokens para streaming: suficiente para la matriz y acorde a los 60s. */
  // 16000 (igual que las llamadas sin stream): con 8000 una HU de ~36 criterios
  // no cabía y el modelo omitía los últimos criterios para respetar el presupuesto.
  private readonly STREAM_MAX_TOKENS = 16000; // Máximo de llamadas de continuación
  private readonly RISK_STRATEGY_MAX_RETRIES = 1;

  private getContentFromResponse(response: DeepSeekResponse | null | undefined): string {
    return response?.choices?.[0]?.message?.content || '';
  }

  // En modo thinking, deepseek-flash consume ~1000-2500 tokens en razonamiento interno antes de generar el JSON.
  // El JSON de risk-strategy tiene ~300-900 tokens; 4000 deja margen para planes con muchas HUs sin truncar.
  private readonly RISK_STRATEGY_MODEL = 'deepseek-flash'; // Usa deepseek-flash para evitar overhead de razonamiento

  private buildRiskStrategyPayload(promptText: string, isRetry = false): DeepSeekRequest {
    const retryInstruction = isRetry
      ? '\n\nIMPORTANTE: Tu respuesta anterior no fue un JSON válido. Devuelve ÚNICAMENTE el objeto JSON completo, iniciando con { y terminando con }, sin texto adicional.'
      : '';

    return {
      model: this.RISK_STRATEGY_MODEL,
      messages: [{ role: 'user', content: `${promptText}${retryInstruction}` }],
      temperature: isRetry ? 0.2 : 0.35,
      max_tokens: isRetry ? 4500 : 4000,
      response_format: { type: 'json_object' },
      thinking: { type: 'disabled' },
    };
  }

  private parseRiskStrategyResponse(response: DeepSeekResponse): AiJsonObject {
    const textContent = this.getContentFromResponse(response).trim();
    const finishReason = response?.choices?.[0]?.finish_reason || 'unknown';

    if (!textContent) {
      throw new Error(
        finishReason === 'length'
          ? 'La IA agotó tokens antes de devolver el JSON completo.'
          : 'La IA no devolvió contenido JSON en la respuesta.',
      );
    }

    // Si el JSON fue truncado por límite de tokens, intentar repararlo
    if (finishReason === 'length') {
      logWarning('[DeepSeek RiskStrategy] Respuesta truncada (finish_reason=length), intentando reparar JSON...');
    }

    return this.parserService.cleanAndParseJSON(textContent);
  }

  private retryRiskStrategy(promptText: string, attempt: number): Observable<AiJsonObject> {
    if (attempt > this.RISK_STRATEGY_MAX_RETRIES) {
      return of(null).pipe(
        map(() => {
          throw new Error('La IA devolvió una respuesta incompleta o inválida al generar el riesgo.');
        }),
      );
    }

    logWarning(
      `[DeepSeek RiskStrategy] Reintentando generación de JSON (${attempt}/${this.RISK_STRATEGY_MAX_RETRIES})`,
    );

    return this.deepSeekClient
      .callDeepSeek('generateRiskStrategy', this.buildRiskStrategyPayload(promptText, true))
      .pipe(map((response) => this.parseRiskStrategyResponse(response)));
  }

  public generateEnhancedStaticSectionContent(
    sectionName: string,
    existingContent: string,
    huSummary: string,
    huCount: number = 1,
  ): Observable<string> {
    const promptText = PROMPTS.STATIC_SECTION_ENHANCEMENT(sectionName, existingContent, huSummary, huCount);
    const payload: DeepSeekRequest = {
      // Usamos deepseek-flash: la sección estática es texto breve y en modo thinking
      // el razonamiento interno (reasoning_content) agotaba los max_tokens dejando
      // message.content = "" (finish_reason=length), lo que provocaba que la app
      // creyera que "ya estaba completa" y no actualizara el front.
      model: this.STREAM_MODEL,
      messages: [{ role: 'user', content: promptText }],
      temperature: 0.2,
      max_tokens: 2500,
      thinking: { type: 'disabled' },
    };

    return this.deepSeekClient.callDeepSeek('enhanceStaticSection', payload).pipe(
      map((response) => {
        const content = this.getContentFromResponse(response).trim();
        if (!content) {
          // No dejar pasar respuestas vacías como "sin cambios": informar el error real.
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

    return this.deepSeekClient.callDeepSeek('generateRiskStrategy', this.buildRiskStrategyPayload(promptText)).pipe(
      switchMap((response) => {
        try {
          return of(this.parseRiskStrategyResponse(response));
        } catch (error) {
          logWarning('[DeepSeek RiskStrategy] Primera respuesta inválida, intentando una segunda vez...', error);
          return this.retryRiskStrategy(promptText, 1);
        }
      }),
    );
  }

  /**
   * Generación en modo STREAM — emite tokens en tiempo real.
   * Retorna Observable<StreamEvent> con reasoning y content acumulados.
   * El último evento tiene done=true y content contiene el JSON completo.
   */
  public generateTestCasesSmartStream(
    description: string,
    acceptanceCriteria: string,
    technique: string,
    userRequest: string = '',
    codeContext: string = '',
    contextSource: ContextSource = 'criteria',
  ): Observable<StreamEvent> {
    const promptText = PROMPTS.DIRECT_GENERATION_PROMPT(
      description,
      acceptanceCriteria,
      technique,
      userRequest,
      codeContext,
      contextSource,
    );
    const payload: DeepSeekRequest = {
      model: this.STREAM_MODEL,
      messages: [{ role: 'user', content: promptText }],
      // Con contexto de código la matriz debe ser estable entre corridas.
      temperature: codeContext.trim() ? 0.2 : 0.5,
      max_tokens: this.STREAM_MAX_TOKENS,
      stream: true,
      stream_options: { include_usage: true },
      thinking: { type: 'disabled' },
    };

    return this.deepSeekClient.callDeepSeekStream('generateTextCases', payload);
  }

  /**
   * Refinamiento en modo STREAM — emite tokens en tiempo real.
   */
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
    const payload: DeepSeekRequest = {
      model: this.STREAM_MODEL,
      messages: [{ role: 'user', content: promptText }],
      temperature: 0.3,
      max_tokens: this.STREAM_MAX_TOKENS,
      stream: true,
      stream_options: { include_usage: true },
      thinking: { type: 'disabled' },
    };

    return this.deepSeekClient.callDeepSeekStream('refineDetailedTestCases', payload);
  }
}
