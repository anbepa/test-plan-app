import { CriterionDoubt as AgentCriterionDoubt } from '@core/ai/criteria-doubts';
import { Directive, inject } from '@angular/core';
import { CriteriaNormalizerService } from '@core/ai/criteria-normalizer.service';
import { criteriaIds } from '@core/ai/criteria-normalizer';
import { HuFormState } from './hu-form.state';
import { logWarning } from '@shared/utils/log-error';

/** Criterios de aceptación: interpretación como lista CA-xx y texto que se envía a la IA. */
@Directive()
export abstract class CriteriaState extends HuFormState {
  private criteriaNormalizer = inject(CriteriaNormalizerService);

  /** Dudas para el área funcional de la interpretación de criterios (van al final de las precondiciones). */
  protected criteriaDoubts: AgentCriterionDoubt[] = [];

  /** Criterios interpretados como lista numerada (CA-xx): cada uno tendrá un escenario propio. */
  normalizedCriteria: string = '';
  /** Criterios originales a los que corresponde normalizedCriteria. */
  protected normalizedCriteriaFor: string = '';
  normalizingCriteria: boolean = false;
  normalizedCriteriaEditing: boolean = false;

  /** Criterios que reciben el agente y la generación: la lista numerada si existe. */
  get effectiveCriteria(): string {
    if (this.contextSource === 'criteria') return this.currentAcceptanceCriteria;
    const raw = this.currentAcceptanceCriteria.trim();
    return raw && this.normalizedCriteriaFor === raw && this.normalizedCriteria.trim()
      ? this.normalizedCriteria.trim()
      : this.currentAcceptanceCriteria;
  }

  get normalizedCriteriaCount(): number {
    return criteriaIds(this.normalizedCriteria).length;
  }

  /** En "Solo criterios" los criterios se envían tal cual; solo se organizan cuando se usa código. */
  protected get needsCriteriaNormalization(): boolean {
    if (this.contextSource === 'criteria') return false;
    const raw = this.currentAcceptanceCriteria.trim();
    return !!raw && this.normalizedCriteriaFor !== raw;
  }

  /** Interpretación en curso: quien la pide mientras tanto espera el mismo resultado. */
  private normalizing?: Promise<void>;

  /** Interpreta los criterios del funcional; si falla, se usan tal cual. */
  refreshNormalizedCriteria(): Promise<void> {
    this.normalizing ??= this.normalizeCriteria().finally(() => (this.normalizing = undefined));
    return this.normalizing;
  }

  private async normalizeCriteria(): Promise<void> {
    if (!this.needsCriteriaNormalization) return;
    const raw = this.currentAcceptanceCriteria.trim();
    if (this.normalizedCriteria.trim()) {
      this.setFlowNotice(
        'criteria',
        'Cambiaron los criterios originales: la lista de criterios a cubrir se volvió a interpretar y reemplaza la anterior (incluidas tus ediciones).',
      );
    }
    this.normalizingCriteria = true;
    this.normalizedCriteriaEditing = false;
    this.cdr.markForCheck();
    let text = '';
    try {
      text = await this.criteriaNormalizer.normalize(this.currentDescription, raw);
      this.criteriaDoubts = this.criteriaNormalizer.doubts(this.currentDescription, raw);
    } catch (error) {
      logWarning('[CRITERIA] No se pudieron interpretar los criterios; se usan tal cual.', error);
    }
    this.normalizingCriteria = false;
    if (raw === this.currentAcceptanceCriteria.trim()) {
      this.normalizedCriteria = text;
      this.normalizedCriteriaFor = raw;
    }
    this.cdr.markForCheck();
  }
}
