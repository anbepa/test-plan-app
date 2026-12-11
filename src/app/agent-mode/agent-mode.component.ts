import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DatePipe } from '@angular/common';
import { AgentStepDialogComponent } from './agent-step-dialog.component';
import { AgentApprovalTableComponent } from './agent-approval-table.component';
import { AgentFlowBoardComponent } from './agent-flow-board.component';
import { AgentBatchComponent } from './agent-batch.component';
import { AgentModeService } from './agent-mode.service';
import { AgentRunner } from './agent-runner';
import { errorMessage } from './agent-runner';
import { approvedScenarios, buildPlanDescriptionHtml, impactLabel, probabilityLabel, riskSentence, risksClipboardText } from './agent-plan';
import {
  AGENT_STEPS,
  AgentMode, AgentSource,
  AgentRun,
  AgentRunStatus,
  AgentScenario,
  AgentSettings,
  AgentStepKey,
  EMPTY_AGENT_SETTINGS,
  EMPTY_RISK_MATRIX,
  RiskMatrixConfig,
} from './agent-mode.model';
import { AI_STAGES, AiStage, DEFAULT_STAGE_MODELS, ModelCatalog, RECOMMENDED_STAGE_MODELS, sanitizeStageModels } from '../services/ai/ai-model-router';
import { ToastService } from '../services/core/toast.service';

interface FieldRow { label: string; ref: string; value: string; }

const RUN_STATUS_LABEL: Record<AgentRunStatus, string> = {
  running: 'En ejecución',
  waiting_approval: 'Esperando aprobación',
  paused: 'Pausada',
  failed: 'Con error',
  completed: 'Completada',
  cancelled: 'Cancelada',
};

/**
 * Modo agente: crea y publica el plan de pruebas de una HU sin intervención,
 * con un tablero que muestra cada paso. Independiente del generador actual.
 */
@Component({
  selector: 'app-agent-mode',
  standalone: true,
  imports: [FormsModule, DatePipe, AgentFlowBoardComponent, AgentStepDialogComponent, AgentApprovalTableComponent, AgentBatchComponent],
  templateUrl: './agent-mode.component.html',
  styleUrls: ['./agent-mode.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AgentModeComponent implements OnInit {
  private readonly service = inject(AgentModeService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  readonly steps = AGENT_STEPS;

  // Formulario de inicio
  huId = '';
  planId = '';
  mode: AgentMode = 'unattended';
  source: AgentSource = 'code';
  startKind: 'one' | 'batch' = 'one';

  readonly settings = signal<AgentSettings>({ ...EMPTY_AGENT_SETTINGS });
  readonly runs = signal<AgentRun[]>([]);
  readonly historyPage = signal(0);
  readonly historyPages = computed(() => Math.max(1, Math.ceil(this.runs().length / 3)));
  readonly pagedRuns = computed(() => {
    const page = Math.min(this.historyPage(), this.historyPages() - 1);
    return this.runs().slice(page * 3, page * 3 + 3);
  });
  readonly run = signal<AgentRun | null>(null);
  readonly selectedStep = signal<AgentStepKey | null>(null);
  readonly dialogStep = signal<AgentStepKey | null>(null);
  readonly busy = signal(false);
  readonly executing = signal(false);
  readonly loadError = signal<string | null>(null);
  readonly showSettings = signal(false);
  /** Contador para forzar el recálculo cuando el orquestador muta la corrida. */
  private readonly tick = signal(0);

  // Parámetros (edición)
  fieldRows: FieldRow[] = [];
  protectedIdsText = '';
  threshold = 85;
  riskMatrix: RiskMatrixConfig = { ...EMPTY_RISK_MATRIX };
  stageModels: Record<string, string> = { ...DEFAULT_STAGE_MODELS } as Record<string, string>;
  // "Datos QA" no se muestra: solo corre con el interruptor del modo manual y queda en automático.
  readonly aiStages = AI_STAGES.filter((s) => s.key !== 'qa_data');
  recommendedModel(stage: AiStage): string { return RECOMMENDED_STAGE_MODELS[stage].replace('claude-', ''); }
  readonly availableModels = signal<string[]>([]);
  readonly modelsDiag = signal<{ loading: boolean; failure?: string; catalog?: ModelCatalog; choices?: { stage: string; label: string; model: string; reason: string }[] } | null>(null);
  sourcePlanId = '';

  private runner: AgentRunner | null = null;
  private cancelled = false;

  readonly runSteps = computed(() => {
    this.tick();
    return [...(this.run()?.steps || [])];
  });

  readonly selectedStepState = computed(() => {
    this.tick();
    const key = this.selectedStep();
    return key ? this.run()?.steps.find((s) => s.key === key) || null : null;
  });

  readonly selectedStepDef = computed(() => AGENT_STEPS.find((s) => s.key === this.selectedStep()) || null);

  readonly scenarios = computed<AgentScenario[]>(() => {
    this.tick();
    return this.run()?.context.scenarios || [];
  });

  readonly approvedCount = computed(() => approvedScenarios(this.scenarios()).length);

  /** Pasos terminados (listos u omitidos) para mostrar el avance. */
  readonly progress = computed(() => {
    const steps = this.runSteps();
    const done = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
    return { done, total: steps.length, percent: steps.length ? Math.round((done / steps.length) * 100) : 0 };
  });

  /** Vista de la corrida (copia superficial para que OnPush note los cambios internos). */
  readonly current = computed(() => {
    this.tick();
    const run = this.run();
    return run ? { ...run } : null;
  });

  ngOnInit(): void {
    this.destroyRef.onDestroy(() => { this.cancelled = true; });
    void this.refresh();
  }

  async refresh(): Promise<void> {
    this.loadError.set(null);
    try {
      const [settings, runs] = await Promise.all([this.service.loadSettings(), this.service.listRuns()]);
      this.settings.set(settings);
      this.fillSettingsForm(settings);
      this.runs.set(runs);
      void this.cleanSavedModels(settings);
    } catch (error) {
      this.loadError.set(`No se pudo cargar el Modo agente: ${errorMessage(error)}. ¿Se aplicó la migración agent_mode.sql?`);
    }
  }

  // -------------------------------------------------------------------------
  // Corridas
  // -------------------------------------------------------------------------

  isPlanProtected(planId: string): boolean {
    return this.settings().protectedPlanIds.includes(String(planId || '').trim());
  }

  async start(): Promise<void> {
    if (this.busy() || this.executing()) return;
    if (this.isPlanProtected(this.planId)) {
      this.toast.error(`El plan ${this.planId} está protegido: el agente no lo modifica.`);
      return;
    }
    this.busy.set(true);
    try {
      const run = await this.service.createRun({ huId: this.huId, azurePlanId: this.planId, mode: this.mode, source: this.source });
      this.run.set(run);
      this.selectedStep.set('hu');
      await this.reloadRuns();
      void this.execute();
    } catch (error) {
      this.toast.error(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }

  async openRun(id: string): Promise<void> {
    if (this.executing()) return;
    this.busy.set(true);
    try {
      const run = await this.service.getRun(id);
      this.run.set(run);
      this.selectedStep.set(run.status === 'completed' ? 'verify' : run.currentStep || 'hu');
      this.bump();
    } catch (error) {
      this.toast.error(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }

  /** Corre (o reanuda) la corrida abierta hasta terminar, fallar o pedir aprobación. */
  async execute(): Promise<void> {
    const run = this.run();
    if (!run || this.executing()) return;
    this.cancelled = false;
    this.executing.set(true);
    this.runner = this.service.createRunner({
      onChange: (r) => {
        if (r.currentStep && this.selectedStep() !== r.currentStep && r.status === 'running') this.selectedStep.set(r.currentStep);
        this.bump();
      },
      isCancelled: () => this.cancelled,
    });
    try {
      const result = await this.runner.run(run, this.settings());
      if (result.status === 'completed') this.toast.success(`Plan ${result.azurePlanId} publicado y verificado.`);
      if (result.status === 'waiting_approval') {
        this.selectedStep.set('approval');
        this.dialogStep.set('approval');
        this.toast.info('El agente espera tu revisión de escenarios.');
      }
      if (result.status === 'failed') this.toast.error(`El agente se detuvo: ${result.error}`);
    } catch (error) {
      this.toast.error(errorMessage(error));
    } finally {
      this.executing.set(false);
      this.bump();
      await this.reloadRuns();
    }
  }

  pause(): void {
    this.cancelled = true;
    this.toast.info('El agente se pausará al terminar el paso actual.');
  }

  async retryFrom(key: AgentStepKey): Promise<void> {
    const run = this.run();
    if (!run || this.executing()) return;
    this.service.createRunner().resetFrom(run, key);
    try {
      await Promise.all(run.steps.map((s) => this.service.saveStep(run, s)));
      await this.service.saveRun(run);
    } catch (error) {
      this.toast.error(errorMessage(error));
      return;
    }
    this.bump();
    void this.execute();
  }

  async deleteRun(id: string): Promise<void> {
    if (this.executing()) return;
    try {
      await this.service.deleteRun(id);
      if (this.run()?.id === id) this.run.set(null);
      await this.reloadRuns();
    } catch (error) {
      this.toast.error(errorMessage(error));
    }
  }

  // -------------------------------------------------------------------------
  // Aprobación de escenarios
  // -------------------------------------------------------------------------

  setScenarios(list: AgentScenario[]): void {
    const run = this.run();
    if (!run) return;
    run.context = { ...run.context, scenarios: list };
    this.bump();
  }

  bumpScenarios(): void {
    this.bump();
  }

  async downloadMatrix(run: AgentRun): Promise<void> {
    try { await this.service.downloadMatrix(run); } catch (error) { this.toast.error(errorMessage(error)); }
  }

  rejectPending(): void {
    this.scenarios().forEach((s) => { if (s.decision === 'pending') s.decision = 'rejected'; });
    this.bump();
  }

  async approveAndContinue(): Promise<void> {
    const run = this.run();
    if (!run || this.executing()) return;
    try {
      await this.service.updateScenarios(run, this.scenarios());
      await this.service.createRunner().approve(run);
      this.dialogStep.set(null);
      this.bump();
      void this.execute();
    } catch (error) {
      this.toast.error(errorMessage(error));
    }
  }

  // -------------------------------------------------------------------------
  // Parámetros
  // -------------------------------------------------------------------------

  addFieldRow(): void {
    this.fieldRows = [...this.fieldRows, { label: '', ref: '', value: '' }];
  }

  removeFieldRow(index: number): void {
    this.fieldRows = this.fieldRows.filter((_, i) => i !== index);
  }

  async loadValuesFromPlan(): Promise<void> {
    const planId = this.sourcePlanId.trim();
    if (!/^\d+$/.test(planId)) {
      this.toast.error('Escribe el ID numérico del plan de Azure.');
      return;
    }
    try {
      const values = await this.service.readFieldValuesFromPlan(planId, this.fieldRows.map((r) => r.ref.trim()).filter(Boolean));
      let filled = 0;
      this.fieldRows = this.fieldRows.map((row) => {
        if (values[row.ref.trim()] !== undefined) { filled++; return { ...row, value: values[row.ref.trim()] }; }
        return row;
      });
      this.toast.success(`${filled} valor(es) leídos del plan ${planId} (solo lectura).`);
    } catch (error) {
      this.toast.error(errorMessage(error));
    }
  }

  async saveSettings(): Promise<void> {
    const rows = this.fieldRows.map((r) => ({ label: r.label.trim(), ref: r.ref.trim(), value: r.value.trim() })).filter((r) => r.ref);
    const invalid = rows.find((r) => !/^(Custom|Microsoft\.VSTS|Bancolombia_Agile)\.[A-Za-z0-9_.-]{1,80}$/.test(r.ref));
    if (invalid) {
      this.toast.error(`"${invalid.ref}" no es un campo de Azure válido (ej. Custom.Xxx).`);
      return;
    }
    const settings: AgentSettings = {
      fieldValues: Object.fromEntries(rows.map((r) => [r.ref, r.value])),
      fieldLabels: Object.fromEntries(rows.map((r) => [r.ref, r.label || r.ref])),
      protectedPlanIds: this.protectedIdsText.split(/[\s,;]+/).map((s) => s.trim()).filter((s) => /^\d+$/.test(s)),
      autoApproveThreshold: Math.max(50, Math.min(100, Math.round(Number(this.threshold) || 85))),
      stageModels: sanitizeStageModels(this.stageModels, {}),
      riskMatrix: {
        enabled: !!this.riskMatrix.enabled,
        appCode: this.riskMatrix.appCode.trim(),
        repositoryName: this.riskMatrix.repositoryName.trim(),
        repositoryTable: this.riskMatrix.repositoryTable.trim(),
        responsible: this.riskMatrix.responsible.trim(),
      },
    };
    try {
      await this.service.saveSettings(settings);
      this.settings.set(settings);
      this.fillSettingsForm(settings);
      this.toast.success('Parámetros del agente guardados.');
    } catch (error) {
      this.toast.error(errorMessage(error));
    }
  }

  // -------------------------------------------------------------------------
  // Vista
  // -------------------------------------------------------------------------

  runStatusLabel(status: AgentRunStatus): string {
    return RUN_STATUS_LABEL[status] || status;
  }

  stepLabel(key: AgentStepKey | null): string {
    return AGENT_STEPS.find((s) => s.key === key)?.label || '';
  }

  riskText = riskSentence;
  impact = impactLabel;
  probability = probabilityLabel;

  async copyRisks(): Promise<void> {
    const risks = this.run()?.context.risks || [];
    if (!risks.length) return;
    try {
      await navigator.clipboard.writeText(risksClipboardText(risks));
      this.toast.success('Riesgos copiados: pégalos en "Añadir" de la pestaña Riesgos en Azure.');
    } catch {
      this.toast.error('No se pudo copiar al portapapeles.');
    }
  }

  previewHtml(): string {
    const run = this.run();
    try {
      return run?.context.hu ? buildPlanDescriptionHtml(run.context) : '';
    } catch {
      return '';
    }
  }

  canResume(): boolean {
    const status = this.run()?.status;
    return !this.executing() && (status === 'paused' || status === 'running' || status === 'failed');
  }

  private fillSettingsForm(settings: AgentSettings): void {
    this.fieldRows = Object.entries(settings.fieldValues).map(([ref, value]) => ({
      ref, value, label: settings.fieldLabels[ref] || ref,
    }));
    this.protectedIdsText = settings.protectedPlanIds.join(', ');
    this.threshold = settings.autoApproveThreshold;
    this.riskMatrix = { ...EMPTY_RISK_MATRIX, ...settings.riskMatrix };
    this.stageModels = { ...settings.stageModels } as Record<string, string>;
  }

  /** Carga (una vez) los modelos reales de la cuenta para el desplegable. */
  async loadModelCatalog(): Promise<void> {
    if (this.availableModels().length) return;
    const catalog = await this.service.fetchCatalog();
    if (catalog.verified) this.availableModels.set(catalog.models.map((m) => m.id));
  }

  /** Quita los modelos guardados que la cuenta ya no tiene y avisa. */
  private async cleanSavedModels(settings: AgentSettings): Promise<void> {
    try {
      const { settings: cleaned, removed } = await this.service.validateStageModels(settings);
      if (!removed.length) return;
      this.settings.set(cleaned);
      this.fillSettingsForm(cleaned);
      this.toast.error(`Modelos que tu cuenta no tiene, quitados de Parámetros: ${removed.join('; ')}.`);
    } catch { /* la validación es secundaria */ }
  }

  /** Diagnóstico: modelos reales de la cuenta y cuál se usaría en cada etapa. */
  async diagnoseModels(): Promise<void> {
    this.modelsDiag.set({ loading: true });
    try {
      const { catalog, choices } = await this.service.diagnoseModels(this.currentSettingsDraft());
      this.availableModels.set(catalog.verified ? catalog.models.map((m) => m.id) : []);
      this.modelsDiag.set({ loading: false, catalog, choices });
    } catch (error) {
      this.modelsDiag.set({ loading: false, failure: errorMessage(error) });
    }
  }

  private currentSettingsDraft(): AgentSettings {
    return { ...this.settings(), stageModels: sanitizeStageModels(this.stageModels, {}) };
  }

  resetStageModels(): void {
    this.stageModels = {};
  }

  private async reloadRuns(): Promise<void> {
    try {
      this.runs.set(await this.service.listRuns());
    } catch { /* el historial es secundario */ }
  }

  private bump(): void {
    this.tick.update((v) => v + 1);
  }
}
