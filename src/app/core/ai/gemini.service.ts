import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { PROMPTS } from '../config/prompts.config';
import { GeminiClientService } from './gemini-client.service';
import { AiJsonObject, GeminiParserService } from './gemini-parser.service';

@Injectable({
  providedIn: 'root',
})
export class GeminiService {
  private geminiClient = inject(GeminiClientService);
  private geminiParser = inject(GeminiParserService);

  public generateEnhancedStaticSectionContent(
    sectionName: string,
    existingContent: string,
    huSummary: string,
    huCount: number = 1,
  ): Observable<string> {
    const promptText: string = PROMPTS.STATIC_SECTION_ENHANCEMENT(sectionName, existingContent, huSummary, huCount);
    const geminiPayload: unknown = {
      contents: [{ parts: [{ text: promptText }] }],
      generationConfig: { maxOutputTokens: 700, temperature: 0.2 },
    };
    return this.geminiClient
      .callGemini('enhanceStaticSection', geminiPayload)
      .pipe(map((response) => this.geminiParser.getTextFromParts(response?.candidates?.[0]?.content?.parts).trim()));
  }

  public generateRiskStrategy(
    huSummary: string,
    availableScenarios: string[],
    huCount: number = 1,
    previousRisks: string[] = [],
  ): Observable<AiJsonObject> {
    const promptText = PROMPTS.RISK_STRATEGY_PROMPT(huSummary, availableScenarios, previousRisks, huCount);
    const payload: unknown = {
      contents: [{ parts: [{ text: promptText }] }],
      generationConfig: {
        maxOutputTokens: 4000,
        temperature: 0.35,
        responseMimeType: 'application/json',
      },
    };

    return this.geminiClient.callGemini('generateRiskStrategy', payload).pipe(
      map((response) => {
        const textContent = this.geminiParser.getTextFromParts(response?.candidates?.[0]?.content?.parts).trim();
        return this.geminiParser.cleanAndParseJSON(textContent);
      }),
    );
  }
}
