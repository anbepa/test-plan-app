import { DestroyRef, Injectable, effect, inject, signal, untracked } from '@angular/core';
import { CodeExplorerAgentService } from '@core/ai/code-explorer-agent.service';
import { HuAgentService, HuCodeSource } from '@core/ai/hu-agent.service';
import { ToastService } from '@core/services/toast.service';
import { CodeAgentEvent } from '@domain/models/code-agent.model';
import { describeError } from '@shared/utils/error-message';
import { logWarning } from '@shared/utils/log-error';
import { Subscription } from 'rxjs';
import { finalize } from 'rxjs/operators';
import { CODE_ERROR } from './branch-picker.store';
import { CodeTargetStore } from './code-target.store';
import { CriteriaStore } from './criteria.store';
import { GeneratorDom } from './generator-dom';
import { HuChangesStore } from './hu-changes.store';
import { HuFormStore } from './hu-form.store';
import { StepPanelsStore } from './step-panels.store';
import { TechContextStore } from './tech-context.store';

/** Agrupa los cambios seguidos (repositorio, rama, grupos) en una sola exploración. */
const AUTO_EXPLORE_DELAY_MS = 800;
const MAX_LOG_LINES = 40;

/** Agente que revisa el código y arma el contexto técnico. */
@Injectable()
export class CodeExplorerStore {
  private readonly agent = inject(CodeExplorerAgentService);
  private readonly huAgent = inject(HuAgentService);
  private readonly toast = inject(ToastService);
  private readonly dom = inject(GeneratorDom);
  private readonly form = inject(HuFormStore);
  private readonly criteria = inject(CriteriaStore);
  private readonly target = inject(CodeTargetStore);
  private readonly changes = inject(HuChangesStore);
  private readonly context = inject(TechContextStore);
  private readonly panels = inject(StepPanelsStore);

  readonly isExploring = signal(false);
  private exploration?: Subscription;
  /** Exploración pedida que aún no termina: quien la pida de nuevo espera la misma. */
  private pending?: Promise<void>;
  /** Descarte del contexto que ya se intentó: no se repite solo tras cancelar o fallar. */
  private attempted = -1;

  constructor() {
    // Explora solo en cuanto la HU y su código están listos; generar los casos sigue siendo a pedido.
    effect((onCleanup) => {
      const discards = this.context.discards();
      const isReady = this.target.isReady();
      untracked(() => {
        // Cambió el código a analizar mientras exploraba: lo que encuentre ya no sirve.
        if (this.isExploring() && this.attempted !== discards) this.cancel();
      });
      if (!isReady) return;
      const timer = setTimeout(() => this.exploreAlone(), AUTO_EXPLORE_DELAY_MS);
      onCleanup(() => clearTimeout(timer));
    });
    inject(DestroyRef).onDestroy(() => this.exploration?.unsubscribe());
  }

  private exploreAlone(): void {
    const isPending = this.attempted !== this.context.discards() && this.context.isEmpty();
    const hasHu = !!this.form.huId().trim() && !!this.form.description().trim();
    if (isPending && hasHu && this.form.usesCode()) void this.explore();
  }

  /** Termina cuando el agente acaba, falla o se cancela. */
  explore(): Promise<void> {
    return (this.pending ??= this.start().finally(() => (this.pending = undefined)));
  }

  private async start(): Promise<void> {
    if (!this.target.isReady()) return;
    if (!this.form.description().trim()) {
      this.context.error.set('Escribe la descripción de la HU antes de explorar el código.');
      return;
    }
    this.attempted = this.context.discards();
    this.panels.dismissNotice('context');
    this.context.error.set(null);
    this.context.log.set([]);
    await this.run({ ...this.target.scope(), mode: this.form.source() });
    this.dom.growFields();
  }

  cancel(): void {
    if (!this.isExploring()) return;
    this.exploration?.unsubscribe();
    this.log('Exploración cancelada.');
  }

  private run(source: HuCodeSource): Promise<void> {
    this.isExploring.set(true);
    const input = {
      ...source,
      workItemChanges: this.changes.fresh(),
      description: this.form.description(),
      acceptanceCriteria: this.criteria.effective(),
      // El agente evalúa la misma lista numerada que luego cubre la generación; mientras se arma, baja el código.
      numberedCriteria: this.criteria.ready().then(() => this.criteria.effective()),
      userRequest: '',
    };
    return new Promise((resolve) => {
      const finish = finalize<CodeAgentEvent>(() => {
        this.isExploring.set(false);
        resolve();
      });
      this.exploration = this.agent
        .explore(input)
        .pipe(finish)
        .subscribe({
          next: (event) => {
            this.log(event.message);
            if (event.type === 'done' && event.context) this.save(event.context, event.filesReviewed || [], source);
          },
          error: (error: unknown) => {
            const message = describeError(error, CODE_ERROR);
            this.context.error.set(message);
            this.toast.error(message);
          },
        });
    });
  }

  private save(text: string, files: string[], source: HuCodeSource): void {
    this.context.save(text, files);
    // Memoria del agente de la HU: el chat de "Ver escenarios" parte de este contexto (no de cero).
    this.huAgent
      .saveTechnicalContext(this.form.huId().trim(), text, source, files)
      .catch((error: unknown) =>
        logWarning('[HU_AGENT] No se guardó el contexto técnico en la memoria de la HU', error),
      );
  }

  private log(message: string): void {
    this.context.log.update((lines) => [...lines, message].slice(-MAX_LOG_LINES));
  }
}
