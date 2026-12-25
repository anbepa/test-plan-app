import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { AiUnifiedService } from '@core/ai/ai-unified.service';
import type { StreamEvent } from '@core/ai/deepseek-client.service';
import {
  GeneratedScenarios,
  ScenarioGenerationInput,
  ScenarioGenerationService,
} from '@core/ai/scenario-generation.service';
import { DetailedTestCase, HUData } from '@domain/models/hu-data.model';
import { aiUserMessage } from '@shared/utils/error-message';
import { logError, logWarning } from '@shared/utils/log-error';
import { Observable, Subject, lastValueFrom } from 'rxjs';
import { takeUntil, tap } from 'rxjs/operators';
import { EditableCase } from '../../test-case-editor/editable-case';
import { CodeExplorerStore } from './code-explorer.store';
import { CodeTargetStore } from './code-target.store';
import { CriteriaStore } from './criteria.store';
import { AUTO_TECHNIQUE, FlowStepId, GeneratorView } from './generator.types';
import { HuFormStore } from './hu-form.store';
import { TechContextStore } from './tech-context.store';

/** HU generada con sus casos, lista para revisar. */
export interface GeneratedHu extends HUData {
  detailedTestCases: EditableCase[];
}

/** Al terminar, los casos se marcan uno a uno: máximo dos segundos en total. */
const ACCEPT_CASE_MS = 400;
const ACCEPT_ALL_MS = 2000;
const ACCEPT_PAUSE_MS = 500;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Generación y refinamiento de los casos de prueba con IA. */
@Injectable()
export class CaseGenerationStore {
  private readonly ai = inject(AiUnifiedService);
  private readonly scenarios = inject(ScenarioGenerationService);
  private readonly form = inject(HuFormStore);
  private readonly criteria = inject(CriteriaStore);
  private readonly target = inject(CodeTargetStore);
  private readonly context = inject(TechContextStore);
  private readonly explorer = inject(CodeExplorerStore);

  readonly view = signal<GeneratorView>('form');
  readonly hu = signal<GeneratedHu | null>(null);
  /** CA-xx que quedaron sin escenario en la última generación. */
  readonly coverageGap = signal<string[]>([]);
  /** La IA respondió, pero sin casos que se puedan leer. */
  readonly answerError = signal<string | null>(null);
  /** No se pudo consultar la IA. */
  readonly requestError = signal<string | null>(null);
  readonly refinementContext = signal('');

  // ── Avance ──

  readonly isGenerating = signal(false);
  readonly reasoning = signal('');
  readonly content = signal('');
  /** Los casos ya llegaron y se van marcando en la ventana de avance. */
  readonly isAccepting = signal(false);
  readonly acceptedCases = signal<number[]>([]);
  readonly progressTitle = computed(() => {
    if (this.isAccepting()) return 'Escenarios identificados';
    // El nombre no es un signal: se consulta en cada generación.
    const provider = this.isGenerating() ? this.ai.getActiveProviderName().replace('(por defecto)', '').trim() : '';
    return `${this.view() === 'editing' ? 'Refinando' : 'Generando'} con ${provider}`;
  });

  // ── Qué falta para poder generar ──

  readonly blockers = computed(() => {
    const form = this.form;
    const required: { label: string; step: FlowStepId; isMissing: boolean }[] = [
      { label: 'ID de la HU', step: 'hu', isMissing: !form.huId() },
      { label: 'título', step: 'hu', isMissing: !form.title() },
      { label: 'sprint', step: 'hu', isMissing: !form.sprint() },
      { label: 'descripción', step: 'hu', isMissing: !form.description() },
      { label: 'criterios de aceptación', step: 'criteria', isMissing: !form.acceptanceCriteria() },
      { label: 'código a analizar', step: 'code', isMissing: form.usesCode() && !this.target.isReady() },
    ];
    return required.filter(({ isMissing }) => isMissing);
  });
  readonly isBusy = computed(() => this.criteria.isNormalizing() || this.explorer.isExploring() || this.isGenerating());
  readonly canGenerate = computed(() => !this.blockers().length && !this.isBusy());

  /** Pedido en curso: cambia al cancelar o al empezar otro, y lo que llegue del anterior se ignora. */
  private request = 0;
  private readonly cancelled$ = new Subject<void>();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.cancel());
  }

  /** Interpreta los criterios y explora el código si hace falta; después genera. */
  async generate(): Promise<void> {
    if (!this.canGenerate()) return;
    this.requestError.set(null);
    this.answerError.set(null);
    await this.criteria.ready();
    if (this.lacksContext()) await this.explorer.explore();
    if (this.lacksContext() || !this.canGenerate()) return;

    const input = this.generationInput();
    const stream = this.ai.generateTestCasesSmartStream(
      input.description,
      input.acceptanceCriteria,
      input.technique,
      '',
      input.codeContext,
      input.contextSource,
    );
    await this.ask(stream, 'No se pudieron generar los casos.', async (content, isCurrent) => {
      const generated = await this.withFullCoverage(input, this.scenarios.buildGenerated(content, input));
      if (isCurrent()) await this.showAccepted(generated?.cases.length ?? 0, isCurrent);
      if (!isCurrent()) return;
      if (!generated) {
        logError('[GENERATION] Stream finalizado sin casos parseables. Longitud content', content.length);
        this.answerError.set(
          'La respuesta de la IA llegó incompleta o con formato inválido. Vuelve a intentar la generación.',
        );
      }
      this.hu.set(this.generatedHu(input, generated));
      this.coverageGap.set(generated?.coverageGap ?? []);
      this.view.set('preview');
    });
  }

  async refine(): Promise<void> {
    const hu = this.hu();
    if (!hu) return;
    this.requestError.set(null);
    this.answerError.set(null);
    const cases = hu.detailedTestCases.map(({ isExpanded: _, ...testCase }) => ({
      ...testCase,
      steps: testCase.steps.map((step) =>
        step.accion.trim() ? step : { ...step, accion: 'Acción no definida por el usuario.' },
      ),
    }));
    const stream = this.ai.refineTestCasesDirectStream(
      hu.originalInput,
      cases,
      AUTO_TECHNIQUE,
      this.refinementContext(),
    );
    await this.ask(stream, 'No se pudieron refinar los casos.', (content) => {
      const refined = this.scenarios.buildRefined(content);
      if (refined) this.setCases(keepExpanded(refined, hu.detailedTestCases));
      this.view.set('editing');
    });
  }

  /** Corta la generación o el refinamiento en curso. */
  cancel(): void {
    this.finish();
    this.cancelled$.next();
  }

  setCases(detailedTestCases: EditableCase[]): void {
    this.hu.update((hu) => hu && { ...hu, detailedTestCases });
  }

  startEditing(): void {
    if (!this.hu()) return;
    this.setCases(this.hu()!.detailedTestCases.map((tc, index) => ({ ...tc, isExpanded: index === 0 })));
    this.view.set('editing');
  }

  stopEditing(): void {
    this.view.set('preview');
  }

  reset(): void {
    this.view.set('form');
    this.hu.set(null);
    this.coverageGap.set([]);
    this.answerError.set(null);
    this.requestError.set(null);
    this.refinementContext.set('');
  }

  private lacksContext(): boolean {
    return this.form.usesCode() && this.context.isEmpty();
  }

  private generationInput(): Required<Omit<ScenarioGenerationInput, 'userRequest'>> {
    return {
      description: this.form.description(),
      acceptanceCriteria: this.criteria.effective(),
      technique: AUTO_TECHNIQUE,
      codeContext: this.form.usesCode() ? this.context.text().trim() : '',
      contextSource: this.form.source(),
      doubts: this.criteria.doubts(),
    };
  }

  private generatedHu(input: ScenarioGenerationInput, generated: GeneratedScenarios | null): GeneratedHu {
    return {
      id: this.form.huId().trim(),
      title: this.form.title().trim(),
      sprint: this.form.sprint().trim(),
      originalInput: {
        generationMode: 'text',
        description: input.description,
        acceptanceCriteria: input.acceptanceCriteria,
        selectedTechnique: AUTO_TECHNIQUE,
        userRequest: '',
        codeContext: input.codeContext || undefined,
        contextSource: input.codeContext ? input.contextSource : undefined,
      },
      generatedScope: generated?.scope ?? '',
      generatedTestCaseTitles: generated?.titles ?? '',
      detailedTestCases: (generated?.cases ?? []).map((tc, index) => ({ ...tc, isExpanded: index === 0 })),
      refinementTechnique: AUTO_TECHNIQUE,
      refinementContext: '',
    };
  }

  /** Si la IA dejó criterios (o cambios de la HU) sin escenario, pide aparte solo los casos que faltan. */
  private async withFullCoverage(
    input: ScenarioGenerationInput,
    generated: GeneratedScenarios | null,
  ): Promise<GeneratedScenarios | null> {
    if (!generated?.coverageGap.length || !this.form.usesCode()) return generated;
    try {
      const repaired = await this.scenarios.repairCoverage(input, generated.cases, generated.coverageGap);
      return { ...generated, ...repaired };
    } catch (error) {
      logWarning('[GENERATION] No se pudo completar la cobertura automáticamente', error);
      return generated;
    }
  }

  /** Muestra el texto en vivo y entrega la respuesta completa a `use`, salvo que se cancele antes. */
  private async ask(
    stream: Observable<StreamEvent>,
    failure: string,
    use: (content: string, isCurrent: () => boolean) => void | Promise<void>,
  ): Promise<void> {
    this.finish();
    this.isGenerating.set(true);
    const request = this.request;
    const isCurrent = () => request === this.request;
    try {
      const last = await lastValueFrom(stream.pipe(tap(this.showProgress), takeUntil(this.cancelled$)), {
        defaultValue: null,
      });
      if (isCurrent()) await use(last?.done ? last.content || '' : '', isCurrent);
    } catch (error) {
      if (!isCurrent()) return;
      logError(failure, error);
      this.requestError.set(`${failure} ${aiUserMessage(error) || 'Intenta de nuevo.'}`);
    }
    if (isCurrent()) this.finish();
  }

  private readonly showProgress = ({ reasoning, content }: StreamEvent): void => {
    this.reasoning.set(reasoning || '');
    this.content.set(content || '');
  };

  private async showAccepted(total: number, isCurrent: () => boolean): Promise<void> {
    this.isAccepting.set(true);
    for (let index = 0; index < total; index++) {
      await wait(Math.min(ACCEPT_CASE_MS, ACCEPT_ALL_MS / total));
      if (!isCurrent()) return;
      this.acceptedCases.update((accepted) => [...accepted, index]);
    }
    if (total) await wait(ACCEPT_PAUSE_MS);
  }

  /** Cierra la ventana de avance y descarta lo que siga llegando del pedido. */
  private finish(): void {
    this.request++;
    this.isGenerating.set(false);
    this.isAccepting.set(false);
    this.acceptedCases.set([]);
    this.reasoning.set('');
    this.content.set('');
  }
}

/** Los casos refinados siguen desplegados si ya lo estaban; el primero siempre. */
function keepExpanded(refined: DetailedTestCase[], previous: EditableCase[]): EditableCase[] {
  const expanded = previous.filter((tc) => tc.isExpanded).map((tc) => tc.title);
  return refined.map((tc, index) => ({ ...tc, isExpanded: index === 0 || expanded.includes(tc.title) }));
}
