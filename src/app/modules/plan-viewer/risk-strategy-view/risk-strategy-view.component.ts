import { BackdropDirective } from '@shared/directives/backdrop.directive';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  OnInit,
  AfterViewChecked,
  AfterViewInit,
  ElementRef,
  inject,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { catchError, finalize, of, tap } from 'rxjs';

import { AiUnifiedService } from '@core/ai/ai-unified.service';
import { ToastService } from '@core/services/toast.service';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { TestPlanMapperService } from '@domain/usecases/data/test-plan-mapper.service';
import { HUData } from '@domain/models/hu-data.model';
import { RiskStrategyData } from '@domain/models/general-sections.model';
import { AzureDevOpsEvidenceService } from '@infrastructure/driven-adapters/integrations/azure-devops-evidence.service';
import { ValidatedPlanInfo } from '@domain/models/azure-devops-evidence.model';
import { PlanSettingsService } from '@domain/usecases/plan/plan-settings.service';
import {
  PlanRisk,
  buildRiskMatrixPayloads,
  normalizeRiskStrategy,
  planRiskFromStrategy,
  riskMatrixMissing,
  riskSentence,
  riskStrategyMissing,
} from '@domain/usecases/plan/risk-matrix';
import {
  createEmptyRisk,
  riskFromAiResponse,
  riskScenarioOptions,
  riskSummaryForAi,
} from '@domain/usecases/plan/risk-ai-response';
import { describeError } from '@shared/utils/error-message';
import { logError } from '@shared/utils/log-error';

@Component({
  selector: 'app-risk-strategy-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [BackdropDirective, FormsModule],
  templateUrl: './risk-strategy-view.component.html',
  styleUrls: [
    './risk-strategy-view.component.scss',
    '../../../shared/components/plan-export-modal/plan-export-modal.component.scss',
  ],
})
export class RiskStrategyViewComponent implements OnInit, AfterViewChecked, AfterViewInit {
  private readonly cdr = inject(ChangeDetectorRef);
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private databaseService = inject(DatabaseService);
  private mapper = inject(TestPlanMapperService);
  private aiService = inject(AiUnifiedService);
  private toastService = inject(ToastService);
  private azureEvidence = inject(AzureDevOpsEvidenceService);
  private planSettings = inject(PlanSettingsService);
  private destroyRef = inject(DestroyRef);
  private host = inject<ElementRef<HTMLElement>>(ElementRef);

  testPlanId: string = '';
  testPlanTitle: string = '';
  isLoading = true;
  isSaving = false;
  loadingAI = false;
  errorAI: string | null = null;
  copiedFieldKey = '';

  huList: HUData[] = [];
  riskScenarioOptions: string[] = [];

  riskData: RiskStrategyData = createEmptyRisk();

  readonly impactOptions = ['1 - Ninguno', '2 - Bajo', '3 - Moderado', '4 - Alto', '5 - Crítico'];

  readonly probabilityOptions = [
    '25% - Poca posibilidad de ocurrir',
    '50% - Puede ocurrir',
    '75% - Gran posibilidad de ocurrir',
    '100% - Ocurrido (Issue)',
  ];

  // Enviar a Azure (pestaña Riesgos del plan)
  showAzureModal = false;
  inputPlanId = '';
  isValidating = false;
  isSending = false;
  validatedPlan: ValidatedPlanInfo | null = null;
  azureError = '';
  sendResult: { created: number; skipped: number } | null = null;

  get uiLocked(): boolean {
    return this.loadingAI || this.isSaving || this.isValidating || this.isSending;
  }

  async ngOnInit(): Promise<void> {
    this.testPlanId = this.route.snapshot.paramMap.get('id') || '';
    this.testPlanTitle = history.state?.testPlanTitle || '';

    if (!this.testPlanId) {
      this.toastService.warning('No se encontró el plan de pruebas');
      this.goBack();
      return;
    }

    await this.loadData();
  }

  ngAfterViewInit(): void {
    this.scheduleAutoResize();
  }

  goBack(): void {
    this.goToPlanDetail();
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
    this.isLoading = true;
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
        this.goBack();
        return;
      }
      this.applyPlan(plan);

      if (savedRisk?.risk_data) {
        this.riskData = this.normalizeRisk(savedRisk.risk_data);
      } else {
        this.riskData = createEmptyRisk();
      }
    } catch (err) {
      logError('Error cargando riesgos', err);
      this.toastService.error('Error al cargar los riesgos del plan');
    } finally {
      this.isLoading = false;
      this.cdr.markForCheck();
      this.needsAutoResize = true;
      this.scheduleAutoResize();
    }
  }

  private applyPlan(plan: any): void {
    this.testPlanTitle = this.testPlanTitle || plan.title || '';
    this.huList = this.mapper.mapDbTestPlanToHUList(plan);
    this.riskScenarioOptions = riskScenarioOptions(this.huList);
  }

  // ── Persistencia ────────────────────────────────────────────────────────────

  async save(): Promise<void> {
    this.isSaving = true;
    const toastId = this.toastService.loading('Guardando riesgos...');
    try {
      const ok = await this.databaseService.upsertRiskStrategy(this.testPlanId, this.riskData);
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
      this.isSaving = false;
      this.cdr.markForCheck();
    }
  }

  // ── IA ──────────────────────────────────────────────────────────────────────

  generateWithAI(): void {
    this.loadingAI = true;
    this.errorAI = null;

    const huSummary = this.mapper.getHuSummaryForAI(this.huList);

    // Pasar el conteo de HUs para ajustar dinámicamente la profundidad del análisis de riesgos:
    // más HUs = más espacio para riesgos complejos, causas múltiples, integraciones, etc.
    // El riesgo ya registrado se envía para que la IA no lo repita y proponga el siguiente.
    this.aiService
      .generateRiskStrategy(huSummary, this.riskScenarioOptions, this.huList.length, riskSummaryForAi(this.riskData))
      .pipe(
        tap((response: any) => {
          this.riskData = riskFromAiResponse(response, this.riskScenarioOptions);
          this.needsAutoResize = true;
          this.scheduleAutoResize();
          this.toastService.success('Riesgo generado con IA');
        }),
        catchError((err) => {
          const msg = err?.message || 'Error desconocido';
          this.errorAI = msg;
          this.toastService.error(`No se pudo generar el riesgo: ${msg}`);
          return of(null);
        }),
        finalize(() => {
          this.loadingAI = false;
          this.cdr.markForCheck();
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe();
  }

  // ── Enviar a Azure ──────────────────────────────────────────────────────────

  /** Faltantes del riesgo antes de enviarlo (vacío = listo). */
  get riskMissing(): string[] {
    return riskStrategyMissing(this.riskData);
  }

  get riskPreview(): string {
    return riskSentence(this.toPlanRisk());
  }

  joinScenarios(list: string[]): string {
    return (
      list
        .map((x) => x.trim())
        .filter(Boolean)
        .join(' // ') || '—'
    );
  }

  openAzureModal(): void {
    if (this.uiLocked) return;
    this.azureError = '';
    this.sendResult = null;
    this.showAzureModal = true;
    setTimeout(() => this.host.nativeElement.querySelector<HTMLInputElement>('#risk-azure-plan-id')?.focus());
  }

  closeAzureModal(): void {
    if (this.isValidating || this.isSending) return;
    this.showAzureModal = false;
  }

  resetAzurePlan(): void {
    this.validatedPlan = null;
    this.azureError = '';
    this.sendResult = null;
  }

  get azurePrimaryLabel(): string {
    if (this.sendResult) return 'Cerrar';
    if (this.isValidating) return 'Validando...';
    if (this.isSending) return 'Enviando...';
    return this.validatedPlan ? 'Enviar a Azure' : 'Validar plan';
  }

  get azurePrimaryDisabled(): boolean {
    if (this.isValidating || this.isSending) return true;
    if (this.sendResult) return false;
    if (this.validatedPlan) return this.riskMissing.length > 0;
    return !this.inputPlanId.trim();
  }

  async azurePrimaryAction(): Promise<void> {
    if (this.sendResult) {
      this.closeAzureModal();
      return;
    }
    if (!this.validatedPlan) {
      await this.validateAzurePlan();
      return;
    }
    await this.sendRiskToAzure();
  }

  private async validateAzurePlan(): Promise<void> {
    const planId = this.inputPlanId.trim();
    if (!planId) return;
    this.isValidating = true;
    this.azureError = '';
    try {
      this.validatedPlan = await this.azureEvidence.validateTestPlan(planId);
    } catch (error) {
      this.azureError = describeError(error, 'No se pudo validar el plan en Azure DevOps.');
    } finally {
      this.isValidating = false;
      this.cdr.markForCheck();
    }
  }

  private async sendRiskToAzure(): Promise<void> {
    if (!this.validatedPlan || this.riskMissing.length) return;
    this.isSending = true;
    this.azureError = '';
    try {
      const riskMatrix = await this.planSettings.loadRiskMatrix();
      const missing = riskMatrixMissing(riskMatrix);
      if (missing.length)
        throw new Error(`Falta configurar la Matriz de Riesgos (${missing.join(', ')}) en Configuración.`);
      const planId = this.validatedPlan.planId;
      const payloads = buildRiskMatrixPayloads([this.toPlanRisk()], planId, riskMatrix);
      const result = await this.azureEvidence.createRiskMatrixEntries(planId, payloads);
      this.sendResult = { created: result.created.length, skipped: result.skipped.length };
      this.toastService.success(
        result.created.length
          ? `Riesgo creado en el plan ${planId}`
          : `El riesgo ya existía en el plan ${planId}: no se duplicó`,
      );
    } catch (error: any) {
      this.azureError = describeError(error, 'No se pudo crear el riesgo en Azure DevOps.');
      this.toastService.error(this.azureError);
    } finally {
      this.isSending = false;
      this.cdr.markForCheck();
    }
  }

  /** Convierte el formulario al riesgo de la matriz; los escenarios llevan el id de su HU ("8104789 - título"). */
  private toPlanRisk(): PlanRisk {
    return planRiskFromStrategy(this.riskData);
  }

  // ── Escenarios ──────────────────────────────────────────────────────────────

  getScenarioOptions(currentValues: string[], index: number): string[] {
    const current = currentValues[index] || '';
    const others = currentValues
      .filter((_, i) => i !== index)
      .map((v) => v.trim())
      .filter(Boolean);

    return this.riskScenarioOptions.filter((opt) => opt.trim() === current.trim() || !others.includes(opt.trim()));
  }

  addPositiveScenario(): void {
    const next = this.nextAvailable(this.riskData.positiveScenarios);
    this.riskData.positiveScenarios = [...this.riskData.positiveScenarios, next];
  }

  removePositiveScenario(i: number): void {
    if (this.riskData.positiveScenarios.length <= 2) return;
    this.riskData.positiveScenarios = this.riskData.positiveScenarios.filter((_, idx) => idx !== i);
  }

  addAlternateScenario(): void {
    const next = this.nextAvailable(this.riskData.alternateScenarios);
    this.riskData.alternateScenarios = [...this.riskData.alternateScenarios, next];
  }

  removeAlternateScenario(i: number): void {
    if (this.riskData.alternateScenarios.length <= 1) return;
    this.riskData.alternateScenarios = this.riskData.alternateScenarios.filter((_, idx) => idx !== i);
  }

  // ── Clipboard ───────────────────────────────────────────────────────────────

  copyField(value: string, key: string): void {
    if (!navigator?.clipboard || !value.trim()) return;
    navigator.clipboard.writeText(value.trim()).then(() => {
      this.copiedFieldKey = key;
      this.cdr.markForCheck();
      setTimeout(() => {
        if (this.copiedFieldKey === key) this.copiedFieldKey = '';
        this.cdr.markForCheck();
      }, 1200);
    });
  }

  // ── Autoajuste de altura de los textareas ────────────────────────────────────

  private needsAutoResize = false;

  ngAfterViewChecked(): void {
    if (this.needsAutoResize) {
      this.needsAutoResize = false;
      this.scheduleAutoResize();
    }
  }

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
  autoResizeAll(): void {
    const nodes = this.host?.nativeElement?.querySelectorAll<HTMLTextAreaElement>('textarea.field-textarea');
    nodes?.forEach((el) => this.fitTextarea(el));
  }

  private fitTextarea(el: HTMLTextAreaElement | null): void {
    if (!el) return;
    el.style.height = '0px';
    el.style.height = el.scrollHeight + 'px';
  }

  // ── Helpers ─────────────────────────────────────────────────────────────────

  private normalizeRisk(raw: unknown): RiskStrategyData {
    return normalizeRiskStrategy(raw);
  }

  private nextAvailable(current: string[]): string {
    const sel = current.map((v) => v.trim()).filter(Boolean);
    return this.riskScenarioOptions.find((o) => !sel.includes(o.trim())) || '';
  }
}
