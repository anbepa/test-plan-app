import { Injectable, inject } from '@angular/core';
import { filter, firstValueFrom } from 'rxjs';
import type { ContextSource } from '@domain/models/code-agent.model';
import type { DetailedTestCase, HUData } from '@domain/models/hu-data.model';
import { AiUnifiedService } from './ai-unified.service';
import { type CriterionDoubt, applyDoubtsToScenarios } from './criteria-doubts';
import { uncoveredCriteria } from './criteria-normalizer';
import {
  casesCoveringGap,
  coverageRepairRequest,
  parseStreamResult,
  withTechnicalReference,
} from './scenario-generation';
import { formatScenarioTitles, normalizeSteps, rawStepsOf } from './scenario-steps';
import { logWarning } from '@shared/utils/log-error';

/** Datos para generar escenarios de una HU (los mismos que pide "Generar planes de prueba"). */
export interface ScenarioGenerationInput {
  description: string;
  acceptanceCriteria: string;
  technique: string;
  /** Contexto técnico del código; vacío en "Solo criterios". */
  codeContext?: string;
  contextSource: ContextSource;
  /** Dudas de los criterios que se anotan en las precondiciones. */
  doubts?: readonly CriterionDoubt[];
  userRequest?: string;
}

export interface GeneratedScenarios {
  scope: string;
  cases: DetailedTestCase[];
  titles: string;
  /** Criterios (o cambios de la HU) que quedaron sin escenario. */
  coverageGap: string[];
}

export interface ScenarioRefinementInput {
  originalInput: HUData['originalInput'];
  cases: DetailedTestCase[];
  technique: string;
  context: string;
}

type AiCase = Record<string, unknown>;

/**
 * Generación y refinamiento de escenarios, fuera de las pantallas: lo usan el generador manual y
 * el Agente de QA, así los dos producen la misma matriz con el mismo prompt.
 */
@Injectable({ providedIn: 'root' })
export class ScenarioGenerationService {
  private readonly ai = inject(AiUnifiedService);

  /** Caso de la IA → caso de la matriz (referencia técnica y pasos normalizados). */
  toTestCase(tc: unknown, contextSource: ContextSource): DetailedTestCase {
    const rest = withTechnicalReference(tc, contextSource) as AiCase;
    return { ...rest, steps: normalizeSteps(rawStepsOf(rest)) } as unknown as DetailedTestCase;
  }

  /** Interpreta la respuesta final del stream de generación. Null si llegó incompleta. */
  buildGenerated(content: string, input: ScenarioGenerationInput): GeneratedScenarios | null {
    const result = parseStreamResult(content);
    if (!result || !result.testCases) return null;
    const raw: AiCase[] = result.testCases || [];
    const cases = applyDoubtsToScenarios(
      input.doubts || [],
      raw.map((tc) => this.toTestCase(tc, input.contextSource)),
    );
    return {
      scope: result.scope || 'Scope no generado',
      cases,
      titles: formatScenarioTitles(raw.map((tc) => String(tc['title'] ?? ''))),
      coverageGap: uncoveredCriteria(
        input.acceptanceCriteria || '',
        raw as { coveredCriteria?: string[] }[],
        input.codeContext || '',
      ),
    };
  }

  /** Si la IA dejó criterios sin escenario, pide solo los que faltan. Null si no agregó nada. */
  async repairCoverage(
    input: ScenarioGenerationInput,
    current: readonly DetailedTestCase[],
    gap: readonly string[],
  ): Promise<{ cases: DetailedTestCase[]; coverageGap: string[] } | null> {
    if (!gap.length) return null;
    const request = coverageRepairRequest(
      gap,
      current.map((tc) => tc.title),
    );
    const content = await this.finalContent({ ...input, userRequest: request });
    const added = casesCoveringGap(parseStreamResult(content)?.testCases, gap);
    if (!added.length) return null;
    const cases = [
      ...current,
      ...applyDoubtsToScenarios(
        input.doubts || [],
        added.map((tc: unknown) => this.toTestCase(tc, input.contextSource)),
      ),
    ];
    return {
      cases,
      coverageGap: uncoveredCriteria(input.acceptanceCriteria || '', cases, input.codeContext || ''),
    };
  }

  /**
   * Flujo completo sin pantalla (para el agente): genera, interpreta y completa la cobertura cuando
   * hay código como contexto. Lanza un error si la respuesta llegó incompleta.
   */
  async generate(input: ScenarioGenerationInput): Promise<GeneratedScenarios> {
    const generated = this.buildGenerated(await this.finalContent(input), input);
    if (!generated) {
      throw new Error(
        'La respuesta de la IA llegó incompleta o con formato inválido. Vuelve a intentar la generación.',
      );
    }
    if (!generated.coverageGap.length || input.contextSource === 'criteria') return generated;
    try {
      const repaired = await this.repairCoverage(input, generated.cases, generated.coverageGap);
      return repaired ? { ...generated, ...repaired } : generated;
    } catch (error) {
      logWarning('[GENERATION] No se pudo completar la cobertura automáticamente', error);
      return generated;
    }
  }

  /** Interpreta la respuesta final del refinamiento. Null si no trajo casos. */
  buildRefined(content: string): DetailedTestCase[] | null {
    const result = parseStreamResult(content);
    if (!result || !result.testCases) return null;
    return (result.testCases as AiCase[]).map(
      (tc) => ({ ...tc, steps: normalizeSteps(rawStepsOf(tc)) }) as unknown as DetailedTestCase,
    );
  }

  /** Refinamiento completo sin pantalla (para el agente). */
  async refine(input: ScenarioRefinementInput): Promise<DetailedTestCase[]> {
    const event = await firstValueFrom(
      this.ai
        .refineTestCasesDirectStream(input.originalInput, input.cases, input.technique, input.context)
        .pipe(filter((e) => !!e?.done)),
    );
    const cases = this.buildRefined(event?.content || '');
    if (!cases) throw new Error('El refinamiento no devolvió escenarios. Vuelve a intentarlo.');
    return cases;
  }

  private async finalContent(input: ScenarioGenerationInput): Promise<string> {
    const event = await firstValueFrom(
      this.ai
        .generateTestCasesSmartStream(
          input.description,
          input.acceptanceCriteria,
          input.technique,
          input.userRequest || '',
          input.codeContext || '',
          input.contextSource,
        )
        .pipe(filter((e) => !!e?.done)),
    );
    return event?.content || '';
  }
}
