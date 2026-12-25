import { Injectable, computed, inject, signal } from '@angular/core';
import { CriterionDoubt } from '@core/ai/criteria-doubts';
import { criteriaIds } from '@core/ai/criteria-normalizer';
import { CriteriaNormalizerService } from '@core/ai/criteria-normalizer.service';
import { logWarning } from '@shared/utils/log-error';
import { GeneratorDom } from './generator-dom';
import { HuFormStore } from './hu-form.store';
import { StepPanelsStore } from './step-panels.store';

/** Criterios de aceptación: interpretación como lista CA-xx y texto que se envía a la IA. */
@Injectable()
export class CriteriaStore {
  private readonly normalizer = inject(CriteriaNormalizerService);
  private readonly dom = inject(GeneratorDom);
  private readonly form = inject(HuFormStore);
  private readonly panels = inject(StepPanelsStore);

  /** Edición en texto; si no, se ven con formato. */
  readonly isEditing = signal(true);
  readonly isNormalizing = signal(false);
  /** Lista numerada (CA-xx) y los criterios originales de los que salió: cada CA tendrá un escenario propio. */
  private readonly normalized = signal({ text: '', source: '' });
  /** Dudas para el área funcional: van al final de las precondiciones. */
  readonly doubts = signal<CriterionDoubt[]>([]);

  private readonly raw = computed(() => this.form.acceptanceCriteria().trim());
  readonly isEmpty = computed(() => !this.raw());
  /** Se muestran con formato en vez del campo de texto. */
  readonly isPreviewing = computed(() => !this.isEditing() && !this.isEmpty());
  private readonly isUpToDate = computed(() => this.normalized().source === this.raw());
  /** En "Solo criterios" se envían tal cual; se organizan únicamente cuando se usa código. */
  readonly needsNormalization = computed(() => this.form.usesCode() && !this.isEmpty() && !this.isUpToDate());
  /** Los originales cambiaron después de interpretarlos. */
  readonly isOutdated = computed(() => this.needsNormalization() && !!this.normalized().text);
  readonly count = computed(() => criteriaIds(this.normalized().text).length);

  /** Criterios que reciben el agente y la generación: la lista numerada si existe. */
  readonly effective = computed(() =>
    this.form.usesCode() && this.isUpToDate() && this.normalized().text
      ? this.normalized().text
      : this.form.acceptanceCriteria(),
  );

  /** Interpretación en curso: quien la pide mientras tanto espera el mismo resultado. */
  private normalizing?: Promise<void>;

  edit(): void {
    this.isEditing.set(true);
    this.dom.editField('tcCurrentAcceptanceCriteria');
  }

  reset(): void {
    this.isEditing.set(true);
    this.normalized.set({ text: '', source: '' });
  }

  /** Espera la lista CA-xx; si los criterios cambian mientras tanto, se vuelven a interpretar. */
  async ready(): Promise<void> {
    while (this.needsNormalization()) await this.normalize();
  }

  /** Interpreta los criterios del funcional; si falla, se usan tal cual. */
  normalize(): Promise<void> {
    this.normalizing ??= this.runNormalizer().finally(() => (this.normalizing = undefined));
    return this.normalizing;
  }

  private async runNormalizer(): Promise<void> {
    if (!this.needsNormalization()) return;
    if (this.isOutdated()) {
      this.panels.notify(
        'criteria',
        'Cambiaron los criterios originales: la lista de criterios a cubrir se volvió a interpretar y reemplaza la anterior (incluidas tus ediciones).',
      );
    }
    const source = this.raw();
    const description = this.form.description();
    this.isNormalizing.set(true);
    let text = '';
    try {
      text = (await this.normalizer.normalize(description, source)).trim();
      this.doubts.set(this.normalizer.doubts(description, source));
    } catch (error) {
      logWarning('[CRITERIA] No se pudieron interpretar los criterios; se usan tal cual.', error);
    }
    this.isNormalizing.set(false);
    if (source === this.raw()) this.normalized.set({ text, source });
  }
}
