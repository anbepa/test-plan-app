import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { AiUnifiedService } from '@core/ai/ai-unified.service';
import { ToastService } from '@core/services/toast.service';
import { ValidatedPlanInfo } from '@domain/models/azure-devops-evidence.model';
import { DbTestPlanWithRelations } from '@domain/models/database.model';
import { RiskStrategyData } from '@domain/models/general-sections.model';
import { HUData } from '@domain/models/hu-data.model';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { TestPlanMapperService } from '@domain/usecases/data/test-plan-mapper.service';
import { PlanSettingsService } from '@domain/usecases/plan/plan-settings.service';
import {
  createEmptyRisk,
  riskFromAiResponse,
  riskScenarioOptions,
  riskSummaryForAi,
} from '@domain/usecases/plan/risk-ai-response';
import {
  buildRiskMatrixPayloads,
  normalizeRiskStrategy,
  planRiskFromStrategy,
  riskMatrixMissing,
  riskSentence,
  riskStrategyMissing,
} from '@domain/usecases/plan/risk-matrix';
import { AzureDevOpsEvidenceService } from '@infrastructure/driven-adapters/integrations/azure-devops-evidence.service';
import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { describeError } from '@shared/utils/error-message';
import { logError } from '@shared/utils/log-error';
import { catchError, finalize, of, tap } from 'rxjs';

type ScenarioList = 'positiveScenarios' | 'alternateScenarios';

/** Riesgos del plan: formulario, propuesta de la IA y envío a la matriz de riesgos de Azure. */
@Component({
  selector: 'app-risk-strategy-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BackdropDirective, FormsModule],
  templateUrl: './risk-strategy-view.component.html',
  styleUrls: [
    './risk-strategy-view.component.scss',
    '../../../shared/components/plan-export-modal/plan-export-modal.component.scss',
  ],
})
export class RiskStrategyViewComponent implements OnInit {
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly databaseService = inject(DatabaseService);
  private readonly mapper = inject(TestPlanMapperService);
  private readonly aiService = inject(AiUnifiedService);
  private readonly toastService = inject(ToastService);
  private readonly azureEvidence = inject(AzureDevOpsEvidenceService);
  private readonly planSettings = inject(PlanSettingsService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  testPlanId: string = '';
  testPlanTitle: string = '';
  readonly isLoading = signal(true);
  readonly isSaving = signal(false);
  readonly loadingAI = signal(false);
  readonly errorAI = signal<string | null>(null);
  readonly copiedFieldKey = signal('');

  huList: HUData[] = [];
  readonly riskScenarioOptions = signal<string[]>([]);

  readonly riskData = signal<RiskStrategyData>(createEmptyRisk());

  readonly impactOptions = ['1 - Ninguno', '2 - Bajo', '3 - Moderado', '4 - Alto', '5 - Crítico'];

  readonly probabilityOptions = [
    '25% - Poca posibilidad de ocurrir',
    '50% - Puede ocurrir',
    '75% - Gran posibilidad de ocurrir',
    '100% - Ocurrido (Issue)',
  ];

  // Enviar a Azure (pestaña Riesgos del plan)
  readonly showAzureModal = signal(false);
  readonly inputPlanId = signal('');
  readonly isValidating = signal(false);
  readonly isSending = signal(false);
  readonly validatedPlan = signal<ValidatedPlanInfo | null>(null);
  readonly azureError = signal('');
  readonly sendResult = signal<{ created: number; skipped: number } | null>(null);

  readonly uiLocked = computed(() => this.loadingAI() || this.isSaving() || this.isValidating() || this.isSending());

  async ngOnInit(): Promise<void> {
    this.testPlanId = this.route.snapshot.paramMap.get('id') || '';
    this.testPlanTitle = history.state?.testPlanTitle || '';

    if (!this.testPlanId) {
      this.toastService.warning('No se encontró el plan de pruebas');
      this.goToPlanDetail();
      return;
    }

    await this.loadData();
  }

  goToPlansList(): void {
    this.router.navigate(['/viewer']);
  }

  goToPlanDetail(): void {
    this.router.navigate(['/viewer'], { queryParams: { id: this.testPlanId } });
  }

  goToCurrentPage(): void {
    if (!this.testPlanId) return;

    this.router.navigate(['/viewer/risk-strategy', this.testPlanId], {
      state: { testPlanTitle: this.testPlanTitle },
    });
  }

  // ── Carga ───────────────────────────────────────────────────────────────────

  private async loadData(): Promise<void> {
    this.isLoading.set(true);
    try {
      // HUs desde la última versión cargada (si existe) y, en paralelo, el plan
      // actual y el riesgo guardado: antes eran dos consultas una tras otra.
      const cached = this.databaseService.getCachedTestPlan(this.testPlanId);
      if (cached) this.applyPlan(cached);
      const [plan, savedRisk] = await Promise.all([
        this.databaseService.getTestPlanById(this.testPlanId),
        this.databaseService.getRiskStrategyByTestPlanId(this.testPlanId),
      ]);
      if (!plan) {
        this.toastService.error('No se pudo cargar el plan de pruebas');
        this.goToPlanDetail();
        return;
      }
      this.applyPlan(plan);

      this.riskData.set(savedRisk?.risk_data ? normalizeRiskStrategy(savedRisk.risk_data) : createEmptyRisk());
    } catch (err) {
      logError('Error cargando riesgos', err);
      this.toastService.error('Error al cargar los riesgos del plan');
    } finally {
      this.isLoading.set(false);
      this.scheduleAutoResize();
    }
  }

  private applyPlan(plan: DbTestPlanWithRelations): void {
    this.testPlanTitle = this.testPlanTitle || plan.title || '';
    this.huList = this.mapper.mapDbTestPlanToHUList(plan);
    this.riskScenarioOptions.set(riskScenarioOptions(this.huList));
  }

  // ── Persistencia ────────────────────────────────────────────────────────────

  async save(): Promise<void> {
    this.isSaving.set(true);
    const toastId = this.toastService.loading('Guardando riesgos...');
    try {
      const ok = await this.databaseService.upsertRiskStrategy(this.testPlanId, this.riskData());
      this.toastService.dismiss(toastId);
      if (ok) {
        this.toastService.success('Riesgos guardados correctamente');
      } else {
        this.toastService.error('No se pudieron guardar los riesgos');
      }
    } catch {
      this.toastService.dismiss(toastId);
      this.toastService.error('Error al guardar los riesgos');
    } finally {
      this.isSaving.set(false);
    }
  }

  // ── IA ──────────────────────────────────────────────────────────────────────

  generateWithAI(): void {
    this.loadingAI.set(true);
    this.errorAI.set(null);

    const huSummary = this.mapper.getHuSummaryForAI(this.huList);

    // Pasar el conteo de HUs para ajustar dinámicamente la profundidad del análisis de riesgos:
    // más HUs = más espacio para riesgos complejos, causas múltiples, integraciones, etc.
    // El riesgo ya registrado se envía para que la IA no lo repita y proponga el siguiente.
    this.aiService
      .generateRiskStrategy(
        huSummary,
        this.riskScenarioOptions(),
        this.huList.length,
        riskSummaryForAi(this.riskData()),
      )
      .pipe(
        tap((response) => {
          this.riskData.set(riskFromAiResponse(response, this.riskScenarioOptions()));
          this.scheduleAutoResize();
          this.toastService.success('Riesgo generado con IA');
        }),
        catchError((err) => {
          const msg = describeError(err, 'Error desconocido');
          this.errorAI.set(msg);
          this.toastService.error(`No se pudo generar el riesgo: ${msg}`);
          return of(null);
        }),
        finalize(() => {
          this.loadingAI.set(false);
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe();
  }

  // ── Enviar a Azure ──────────────────────────────────────────────────────────

  /** Faltantes del riesgo antes de enviarlo (vacío = listo). */
  readonly riskMissing = computed<string[]>(() => riskStrategyMissing(this.riskData()));

  readonly riskPreview = computed(() => riskSentence(planRiskFromStrategy(this.riskData())));

  joinScenarios(list: string[]): string {
    return (
      list
        .map((x) => x.trim())
        .filter(Boolean)
        .join(' // ') || '—'
    );
  }

  openAzureModal(): void {
    if (this.uiLocked()) return;
    this.azureError.set('');
    this.sendResult.set(null);
    this.showAzureModal.set(true);
    setTimeout(() => this.host.nativeElement.querySelector<HTMLInputElement>('#risk-azure-plan-id')?.focus());
  }

  closeAzureModal(): void {
    if (this.isValidating() || this.isSending()) return;
    this.showAzureModal.set(false);
  }

  resetAzurePlan(): void {
    this.validatedPlan.set(null);
    this.azureError.set('');
    this.sendResult.set(null);
  }

  readonly azurePrimaryLabel = computed(() => {
    if (this.sendResult()) return 'Cerrar';
    if (this.isValidating()) return 'Validando...';
    if (this.isSending()) return 'Enviando...';
    return this.validatedPlan() ? 'Enviar a Azure' : 'Validar plan';
  });

  readonly azurePrimaryDisabled = computed(() => {
    if (this.isValidating() || this.isSending()) return true;
    if (this.sendResult()) return false;
    if (this.validatedPlan()) return this.riskMissing().length > 0;
    return !this.inputPlanId().trim();
  });

  async azurePrimaryAction(): Promise<void> {
    if (this.sendResult()) {
      this.closeAzureModal();
      return;
    }
    if (!this.validatedPlan()) {
      await this.validateAzurePlan();
      return;
    }
    await this.sendRiskToAzure();
  }

  private async validateAzurePlan(): Promise<void> {
    const planId = this.inputPlanId().trim();
    if (!planId) return;
    this.isValidating.set(true);
    this.azureError.set('');
    try {
      this.validatedPlan.set(await this.azureEvidence.validateTestPlan(planId));
    } catch (error) {
      this.azureError.set(describeError(error, 'No se pudo validar el plan en Azure DevOps.'));
    } finally {
      this.isValidating.set(false);
    }
  }

  private async sendRiskToAzure(): Promise<void> {
    if (!this.validatedPlan() || this.riskMissing().length) return;
    this.isSending.set(true);
    this.azureError.set('');
    try {
      const riskMatrix = await this.planSettings.loadRiskMatrix();
      const missing = riskMatrixMissing(riskMatrix);
      if (missing.length)
        throw new Error(`Falta configurar la Matriz de Riesgos (${missing.join(', ')}) en Configuración.`);
      const planId = this.validatedPlan()!.planId;
      const payloads = buildRiskMatrixPayloads([planRiskFromStrategy(this.riskData())], planId, riskMatrix);
      const result = await this.azureEvidence.createRiskMatrixEntries(planId, payloads);
      this.sendResult.set({ created: result.created.length, skipped: result.skipped.length });
      this.toastService.success(
        result.created.length
          ? `Riesgo creado en el plan ${planId}`
          : `El riesgo ya existía en el plan ${planId}: no se duplicó`,
      );
    } catch (error) {
      this.azureError.set(describeError(error, 'No se pudo crear el riesgo en Azure DevOps.'));
      this.toastService.error(this.azureError());
    } finally {
      this.isSending.set(false);
    }
  }

  // ── Escenarios ──────────────────────────────────────────────────────────────

  getScenarioOptions(currentValues: string[], index: number): string[] {
    const current = currentValues[index] || '';
    const others = currentValues
      .filter((_, i) => i !== index)
      .map((v) => v.trim())
      .filter(Boolean);

    return this.riskScenarioOptions().filter((opt) => opt.trim() === current.trim() || !others.includes(opt.trim()));
  }

  updateRisk(change: Partial<RiskStrategyData>): void {
    this.riskData.update((risk) => ({ ...risk, ...change }));
  }

  setScenario(list: ScenarioList, index: number, value: string): void {
    this.updateRisk({ [list]: this.riskData()[list].map((scenario, i) => (i === index ? value : scenario)) });
  }

  addScenario(list: ScenarioList): void {
    this.updateRisk({ [list]: [...this.riskData()[list], this.nextAvailable(this.riskData()[list])] });
  }

  removeScenario(list: ScenarioList, index: number): void {
    this.updateRisk({ [list]: this.riskData()[list].filter((_, i) => i !== index) });
  }

  // ── Clipboard ───────────────────────────────────────────────────────────────

  copyField(value: string, key: string): void {
    if (!navigator?.clipboard || !value.trim()) return;
    navigator.clipboard.writeText(value.trim()).then(() => {
      this.copiedFieldKey.set(key);
      setTimeout(() => {
        if (this.copiedFieldKey() === key) this.copiedFieldKey.set('');
      }, 1200);
    });
  }

  // ── Autoajuste de altura de los textareas ────────────────────────────────────

  private scheduleAutoResize(): void {
    requestAnimationFrame(() => {
      this.autoResizeAll();
      setTimeout(() => this.autoResizeAll(), 120);
    });
  }

  /** Ajusta la altura de un único textarea al contenido. */
  autoResize(event: Event): void {
    const el = event.target as HTMLTextAreaElement;
    this.fitTextarea(el);
  }

  /** Reajusta todos los textareas del formulario (tras cargar datos o generar con IA). */
  private autoResizeAll(): void {
    const nodes = this.host.nativeElement.querySelectorAll<HTMLTextAreaElement>('textarea.field-textarea');
    nodes.forEach((el) => this.fitTextarea(el));
  }

  private fitTextarea(el: HTMLTextAreaElement): void {
    el.style.height = '0px';
    el.style.height = el.scrollHeight + 'px';
  }

  // ── Helpers ─────────────────────────────────────────────────────────────────

  private nextAvailable(current: string[]): string {
    const sel = current.map((v) => v.trim()).filter(Boolean);
    return this.riskScenarioOptions().find((o) => !sel.includes(o.trim())) || '';
  }
}
