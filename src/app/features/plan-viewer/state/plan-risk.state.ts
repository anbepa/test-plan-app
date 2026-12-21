import { buildScenarioOptionsForRisk } from '@shared/utils/risk-scenarios';
import { catchError, finalize, tap, of } from 'rxjs';
import { RiskStrategyData } from '@shared/models/general-sections.model';

import { PlanSectionsState } from './plan-sections.state';

/** Estrategia de riesgos del plan abierto: propuesta con IA, edición y guardado. */
export abstract class PlanRiskState extends PlanSectionsState {
  loadingRiskAI: boolean = false;
  errorRiskAI: string | null = null;

  riskScenarioOptions: string[] = [];
  riskStrategyData: RiskStrategyData = this.createDefaultRiskStrategyData();
  protected riskSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private riskSavePromise: Promise<void> | null = null;
  private riskSaveQueued = false;

  handleRiskDataChange(riskData: RiskStrategyData): void {
    this.riskStrategyData = {
      ...riskData,
      positiveScenarios: [...riskData.positiveScenarios],
      alternateScenarios: [...riskData.alternateScenarios],
    };
    void this.autoSaveRiskStrategy().catch((error) => {
      console.warn('⚠️ No se pudo auto-guardar el riesgo:', error);
    });
    this.cdr.detectChanges();
  }

  generateRiskStrategyWithAI(): void {
    if (!this.selectedTestPlan || this.huList.length === 0) {
      this.riskStrategyData = this.createDefaultRiskStrategyData();
      this.riskScenarioOptions = [];
      this.cdr.detectChanges();
      return;
    }

    const huSummary = this.mapper.getHuSummaryForAI(this.huList);
    this.riskScenarioOptions = this.buildScenarioOptionsForRisk();

    this.loadingRiskAI = true;
    this.errorRiskAI = null;
    this.cdr.detectChanges();

    const previousRisk = this.riskStrategyData?.probabilidadDe?.trim()
      ? [
          `Evento: ${this.riskStrategyData.probabilidadDe.trim()} | Causa: ${(this.riskStrategyData.puedeOcurrir || '').trim()} | Consecuencia: ${(this.riskStrategyData.loQuePodriaOcasionar || '').trim()}`,
        ]
      : [];
    this.aiService
      .generateRiskStrategy(huSummary, this.riskScenarioOptions, this.huList.length, previousRisk)
      .pipe(
        tap((response: any) => {
          this.riskStrategyData = this.mapRiskAiResponse(response);
          void this.autoSaveRiskStrategy(true).catch((error) => {
            console.warn('⚠️ No se pudo guardar el riesgo generado por IA:', error);
          });
          this.toastService.success('Riesgo para estrategia de pruebas generado con IA');
        }),
        catchError((err) => {
          const errorMsg = err?.message || 'Error desconocido al generar riesgo con IA';
          this.errorRiskAI = errorMsg;
          this.toastService.error(`No se pudo generar el riesgo: ${errorMsg}`);
          return of(null);
        }),
        finalize(() => {
          this.loadingRiskAI = false;
          this.cdr.detectChanges();
        }),
      )
      .subscribe();
  }

  protected createDefaultRiskStrategyData(): RiskStrategyData {
    return {
      probabilidadDe: '',
      puedeOcurrir: '',
      loQuePodriaOcasionar: '',
      impacto: '',
      probabilidad: '',
      positiveScenarios: ['', ''],
      alternateScenarios: [''],
    };
  }

  protected buildScenarioOptionsForRisk(): string[] {
    return buildScenarioOptionsForRisk(this.huList);
  }

  private mapRiskAiResponse(response: any): RiskStrategyData {
    const impactOption = this.mapImpactFromAi(response?.impactLevel);
    const probabilityOption = this.mapProbabilityFromAi(response?.probabilityLevel);

    const positiveScenarios = this.normalizeScenarioSelection(response?.positiveScenarios, 2, 2);
    const alternateScenarios = this.normalizeScenarioSelection(response?.alternateScenarios, 1, 1);

    return {
      probabilidadDe: (response?.probabilidadDe || '').toString().trim(),
      puedeOcurrir: (response?.puedeOcurrir || '').toString().trim(),
      loQuePodriaOcasionar: (response?.loQuePodriaOcasionar || '').toString().trim(),
      impacto: impactOption,
      probabilidad: probabilityOption,
      positiveScenarios,
      alternateScenarios,
    };
  }

  private mapImpactFromAi(value: unknown): string {
    const impactMap: Record<number, string> = {
      1: '1 - Ninguno',
      2: '2 - Bajo',
      3: '3 - Moderado',
      4: '4 - Alto',
      5: '5 - Crítico',
    };

    const numeric = Number(value);
    return impactMap[numeric] || '';
  }

  private mapProbabilityFromAi(value: unknown): string {
    const probabilityMap: Record<number, string> = {
      25: '25% - Poca posibilidad de ocurrir',
      50: '50% - Puede ocurrir',
      75: '75% - Gran posibilidad de ocurrir',
      100: '100% - Ocurrido (Issue)',
    };

    const numeric = Number(value);
    return probabilityMap[numeric] || '';
  }

  private normalizeScenarioSelection(rawScenarios: unknown, minItems: number, maxItems: number): string[] {
    const aiScenarios = Array.isArray(rawScenarios)
      ? rawScenarios.map((item) => (item ?? '').toString().trim()).filter(Boolean)
      : [];

    const normalizedFromOptions = aiScenarios.map((aiScenario) => {
      const exact = this.riskScenarioOptions.find((option) => option === aiScenario);
      if (exact) {
        return exact;
      }

      const partial = this.riskScenarioOptions.find(
        (option) =>
          option.toLowerCase().includes(aiScenario.toLowerCase()) ||
          aiScenario.toLowerCase().includes(option.toLowerCase()),
      );

      return partial || aiScenario;
    });

    const merged = [...normalizedFromOptions];
    this.riskScenarioOptions.forEach((option) => {
      if (merged.length >= maxItems) {
        return;
      }
      if (!merged.includes(option)) {
        merged.push(option);
      }
    });

    while (merged.length < minItems) {
      merged.push('');
    }

    return merged.slice(0, maxItems);
  }

  protected async loadRiskStrategyFromDatabase(testPlanId: string): Promise<void> {
    if (!testPlanId) {
      return;
    }

    const savedRisk = await this.databaseService.getRiskStrategyByTestPlanId(testPlanId);
    if (!savedRisk?.risk_data) {
      return;
    }

    const riskData = savedRisk.risk_data as Partial<RiskStrategyData>;
    this.riskStrategyData = {
      probabilidadDe: (riskData?.probabilidadDe || '').toString().trim(),
      puedeOcurrir: (riskData?.puedeOcurrir || '').toString().trim(),
      loQuePodriaOcasionar: (riskData?.loQuePodriaOcasionar || '').toString().trim(),
      impacto: (riskData?.impacto || '').toString().trim(),
      probabilidad: (riskData?.probabilidad || '').toString().trim(),
      positiveScenarios: Array.isArray(riskData?.positiveScenarios)
        ? riskData.positiveScenarios.map((item) => (item ?? '').toString().trim()).filter((item) => item.length > 0)
        : ['', ''],
      alternateScenarios: Array.isArray(riskData?.alternateScenarios)
        ? riskData.alternateScenarios.map((item) => (item ?? '').toString().trim()).filter((item) => item.length > 0)
        : [''],
    };

    while (this.riskStrategyData.positiveScenarios.length < 2) {
      this.riskStrategyData.positiveScenarios.push('');
    }
    while (this.riskStrategyData.alternateScenarios.length < 1) {
      this.riskStrategyData.alternateScenarios.push('');
    }
  }

  private async persistRiskStrategy(): Promise<void> {
    if (!this.selectedTestPlan?.id) {
      return;
    }

    const success = await this.databaseService.upsertRiskStrategy(this.selectedTestPlan.id, this.riskStrategyData);
    if (!success) {
      throw new Error('No se pudo guardar el riesgo en base de datos');
    }
  }

  private scheduleRiskSaveProcessing(): Promise<void> {
    this.riskSaveQueued = true;

    if (this.riskSavePromise) {
      return this.riskSavePromise;
    }

    this.riskSavePromise = (async () => {
      try {
        do {
          this.riskSaveQueued = false;
          await this.persistRiskStrategy();
        } while (this.riskSaveQueued);
      } finally {
        this.riskSavePromise = null;
        this.riskSaveQueued = false;
      }
    })();

    return this.riskSavePromise;
  }

  async autoSaveRiskStrategy(force: boolean = false): Promise<void> {
    if (!this.selectedTestPlan?.id) {
      return;
    }

    if (this.riskSaveTimer) {
      clearTimeout(this.riskSaveTimer);
      this.riskSaveTimer = null;
    }

    if (force) {
      await this.scheduleRiskSaveProcessing();
      return;
    }

    this.riskSaveTimer = setTimeout(() => {
      this.riskSaveTimer = null;
      this.scheduleRiskSaveProcessing().catch((error) => {
        console.error('⚠️ Error en auto-guardado diferido de riesgo:', error);
      });
    }, 800);
  }
}
