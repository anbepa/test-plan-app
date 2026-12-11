import { Injectable } from '@angular/core';
import { firstValueFrom, Observable } from 'rxjs';
import { filter, last } from 'rxjs/operators';
import { SupabaseClientService } from '../services/database/supabase-client.service';
import { AzureDevOpsIntegrationService } from '../services/integrations/azure-devops-integration.service';
import { AzureDevOpsEvidenceService } from '../services/integrations/azure-devops-evidence.service';
import { CodeExplorerAgentService } from '../services/ai/code-explorer-agent.service';
import { AiUsageMeter, formatUsageLine } from '../services/ai/ai-usage-meter.service';
import { GitHubModelsService } from '../services/ai/github-models.service';
import { AiModelRouter } from '../services/ai/ai-model-router.service';
import { AI_STAGES, AiStage, ModelCatalog, chooseStageModel, cleanStageModels, sanitizeStageModels } from '../services/ai/ai-model-router';
import { GitHubModelsIntegrationService } from '../services/integrations/github-models-integration.service';
import { parseStreamResult, coverageRepairRequest, casesCoveringGap, withTechnicalReference } from '../services/ai/scenario-generation';
import { TestPlanMapperService } from '../services/database/test-plan-mapper.service';
import { AzureReposService } from '../services/integrations/azure-repos.service';
import { formatQaData } from '../shared/utils/qa-data';
import { buildScenarioOptionsForRisk } from '../shared/utils/risk-scenarios';
import { GeneralSectionsConfigService } from '../services/core/general-sections-config.service';
import {
  formatNormalizedCriteria,
  isNormalizedCriteria,
  parseNormalizedCriteria,
  uncoveredCriteria,
  criteriaIds,
} from '../services/ai/criteria-normalizer';
import { buildPlanTitle } from '../shared/utils/plan-title';
import { compactStaticSectionText } from '../shared/utils/static-section-text';
import { ExportService } from '../services/export/export.service';
import { HUData } from '../models/hu-data.model';
import {
  AgentCriterionDoubt,
  AgentHu,
  AgentJudgeRound,
  AgentRisk,
  AgentRun,
  AgentRunContext,
  AgentScenario,
  AgentSettings,
  AgentStartInput,
  AgentStepKey,
  AgentStepState,
  EMPTY_AGENT_SETTINGS,
  EMPTY_RISK_MATRIX,
  RiskMatrixConfig,
  createInitialSteps,
} from './agent-mode.model';
import { AGENT_CRITERIA_PROMPT_VERSION, AGENT_CRITERIA_SYSTEM, AGENT_CRITERIA_USER } from './agent-criteria-prompt';
import { AgentFatalError, AgentGateway, AgentLogger, AgentRunner, AgentStepResult, isProtectedPlan } from './agent-runner';
import {
  JUDGE_SYSTEM_PROMPT,
  approvedScenarios,
  buildJudgePrompt,
  buildRepairFeedback,
  safeDuplicateIds,
  weakScenarioTargets,
  buildRewritePrompt,
  applyRewrites,
  REWRITE_SYSTEM_PROMPT,
  rewriteMaxTokens,
  AGENT_GENERATION_RULES,
  criterionCoverage,
  overLimitScenarioIds,
  outOfScopeScenarios,
  isRegressionScenario,
  criteriaCacheKey,
  doubtsOfCriteria,
  applyDoubtsToScenarios,
  doubtsBlock,
  coverageLine,
  buildPlanDescriptionHtml,
  parseJudgeResponse,
  riskSentence,
  toAgentRisk,
  toAgentScenario,
  verifyPublishedPlan,
  workItemHtmlUrl,
  buildRiskMatrixPayloads,
  riskMatrixMissing,
} from './agent-plan';

/** El Modo agente usa siempre Copilot (GitHub Models), sin importar el proveedor activo. */
const COPILOT_PROVIDER = 'github-models';
const AUTO_TECHNIQUE = 'Automática';
/** Igual que el modo manual: un riesgo por generación. */
const RISK_COUNT = 1;

/** Vueltas máximas de corrección del juez (cuida el costo de tokens). */
const MAX_REPAIR_ROUNDS = 1;
/** Tope de tokens (entrada + salida) del bucle del juez en un paso: si se pasa, no se abre otra vuelta. */
const JUDGE_TOKEN_BUDGET = 60_000;

const RUN_COLUMNS = 'id, hu_id, azure_plan_id, mode, status, current_step, hu_title, judge_score, context, error, created_at, updated_at, finished_at';
const STEP_COLUMNS = 'step_key, status, attempt, summary, log, error, started_at, finished_at';

/**
 * Conecta el orquestador (AgentRunner) con Copilot, Azure DevOps y Supabase.
 * Reutiliza los servicios del flujo actual (importar HU, agente de código,
 * generación, riesgos, secciones, publicación) sin modificar su comportamiento.
 */
@Injectable({ providedIn: 'root' })
export class AgentModeService implements AgentGateway {
  /** Riesgos ya generados cuyo alta en el plugin falló: el reintento los reutiliza. */
  private readonly pendingRisks = new Map<string, AgentRisk[]>();

  constructor(
    private supabaseClient: SupabaseClientService,
    private azureIntegration: AzureDevOpsIntegrationService,
    private azureEvidence: AzureDevOpsEvidenceService,
    private codeExplorer: CodeExplorerAgentService,
    private copilot: GitHubModelsService,
    private generalSections: GeneralSectionsConfigService,
    private mapper: TestPlanMapperService,
    private azureRepos: AzureReposService,
    private usageMeter: AiUsageMeter,
    private modelRouter: AiModelRouter,
    private modelsIntegration: GitHubModelsIntegrationService,
    private exportService: ExportService,
  ) {}

  private get db() {
    return this.supabaseClient.supabase;
  }

  // -------------------------------------------------------------------------
  // Corridas
  // -------------------------------------------------------------------------

  createRunner(hooks: ConstructorParameters<typeof AgentRunner>[1] = {}): AgentRunner {
    return new AgentRunner(this, hooks);
  }

  async createRun(input: AgentStartInput): Promise<AgentRun> {
    const huId = String(input.huId || '').trim();
    const planId = String(input.azurePlanId || '').trim();
    if (!/^\d+$/.test(huId)) throw new Error('El ID de la HU debe ser numérico.');
    if (!/^\d+$/.test(planId)) throw new Error('El ID del plan de Azure debe ser numérico.');

    const settings = await this.loadSettings();
    if (isProtectedPlan(planId, settings)) {
      throw new Error(`El plan ${planId} está protegido: el agente no lo modifica.`);
    }

    const { data, error } = await this.db
      .from('agent_runs')
      .insert({ hu_id: huId, azure_plan_id: planId, mode: input.mode, status: 'running', context: { source: input.source === 'criteria' ? 'criteria' : 'code' } })
      .select(RUN_COLUMNS)
      .single();
    if (error || !data) throw new Error(error?.message || 'No se pudo crear la corrida.');

    const run = this.toRun(data, []);
    run.steps = createInitialSteps();
    const rows = run.steps.map((s) => ({ run_id: run.id, step_key: s.key, status: s.status }));
    const { error: stepsError } = await this.db.from('agent_run_steps').insert(rows);
    if (stepsError) throw new Error(stepsError.message);
    return run;
  }

  async listRuns(limit = 30): Promise<AgentRun[]> {
    const { data, error } = await this.db
      .from('agent_runs')
      .select('id, hu_id, azure_plan_id, mode, status, current_step, hu_title, judge_score, error, created_at, updated_at, finished_at')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw new Error(error.message);
    return (data || []).map((row: any) => this.toRun({ ...row, context: {} }, []));
  }

  async getRun(id: string): Promise<AgentRun> {
    const [{ data, error }, { data: steps, error: stepsError }] = await Promise.all([
      this.db.from('agent_runs').select(RUN_COLUMNS).eq('id', id).single(),
      this.db.from('agent_run_steps').select(STEP_COLUMNS).eq('run_id', id),
    ]);
    if (error || !data) throw new Error(error?.message || 'Corrida no encontrada.');
    if (stepsError) throw new Error(stepsError.message);
    return this.toRun(data, steps || []);
  }

  async deleteRun(id: string): Promise<void> {
    const { error } = await this.db.from('agent_runs').delete().eq('id', id);
    if (error) throw new Error(error.message);
  }

  async saveRun(run: AgentRun): Promise<void> {
    const { error } = await this.db.from('agent_runs').update({
      status: run.status,
      current_step: run.currentStep,
      hu_title: run.huTitle,
      judge_score: run.judgeScore,
      context: run.context,
      error: run.error,
      finished_at: run.finishedAt,
    }).eq('id', run.id);
    if (error) throw Object.assign(new Error(`No se pudo guardar la corrida: ${error.message}`), { retryable: true });
  }

  async saveStep(run: AgentRun, step: AgentStepState): Promise<void> {
    const { error } = await this.db.from('agent_run_steps').update({
      status: step.status,
      attempt: step.attempt,
      summary: step.summary,
      log: step.log.slice(-60),
      error: step.error,
      started_at: step.startedAt,
      finished_at: step.finishedAt,
    }).eq('run_id', run.id).eq('step_key', step.key);
    if (error) throw Object.assign(new Error(`No se pudo guardar el paso: ${error.message}`), { retryable: true });
  }

  // -------------------------------------------------------------------------
  // Parámetros
  // -------------------------------------------------------------------------

  /** ¿El error es "falta la columna stage_models" (migración sin aplicar)? */
  private missingStageModelsColumn(error: { message?: string } | null): boolean {
    return !!error && /stage_models/i.test(error.message || '');
  }

  async loadSettings(): Promise<AgentSettings> {
    const columns = 'field_values, field_labels, protected_plan_ids, auto_approve_threshold, risk_matrix';
    let { data, error } = await this.db.from('agent_settings').select(`${columns}, stage_models`).maybeSingle();
    // Sin la columna (migración pendiente) el agente sigue con los modelos recomendados.
    if (this.missingStageModelsColumn(error)) ({ data, error } = await this.db.from('agent_settings').select(columns).maybeSingle());
    if (error) throw new Error(error.message);
    if (!data) return { ...EMPTY_AGENT_SETTINGS };
    return {
      fieldValues: (data.field_values || {}) as Record<string, string>,
      fieldLabels: (data.field_labels || {}) as Record<string, string>,
      protectedPlanIds: (data.protected_plan_ids || []) as string[],
      autoApproveThreshold: Number(data.auto_approve_threshold) || EMPTY_AGENT_SETTINGS.autoApproveThreshold,
      riskMatrix: toRiskMatrixConfig(data.risk_matrix),
      stageModels: sanitizeStageModels((data as any).stage_models),
    };
  }

  async saveSettings(settings: AgentSettings): Promise<void> {
    const { data: userData } = await this.db.auth.getUser();
    const userId = userData?.user?.id;
    if (!userId) throw new Error('Sesión inválida. Inicia sesión nuevamente.');
    const row = {
      user_id: userId,
      field_values: settings.fieldValues,
      field_labels: settings.fieldLabels,
      protected_plan_ids: settings.protectedPlanIds,
      auto_approve_threshold: settings.autoApproveThreshold,
      risk_matrix: settings.riskMatrix,
    };
    let { error } = await this.db.from('agent_settings').upsert({ ...row, stage_models: settings.stageModels });
    if (this.missingStageModelsColumn(error)) {
      ({ error } = await this.db.from('agent_settings').upsert(row));
      if (!error) throw new Error('Parámetros guardados, pero los modelos por etapa no: falta aplicar la migración (columna stage_models en agent_settings).');
    }
    if (error) throw new Error(error.message);
  }

  /** Lee de un plan de Azure (solo lectura) los valores actuales de los campos configurados. */
  async readFieldValuesFromPlan(planId: string, refs: string[]): Promise<Record<string, string>> {
    const fields = await this.azureEvidence.getWorkItemFields(planId);
    return refs.reduce<Record<string, string>>((acc, ref) => {
      const value = fields[ref];
      if (value !== undefined && value !== null && String(value).trim()) acc[ref] = String(value);
      return acc;
    }, {});
  }

  // -------------------------------------------------------------------------
  // Pasos
  // -------------------------------------------------------------------------

  /** Ejecuta el paso midiendo los tokens que consumen sus llamadas a Copilot (queda en el registro del paso). */
  async executeStep(key: AgentStepKey, run: AgentRun, settings: AgentSettings, log: AgentLogger): Promise<AgentStepResult> {
    this.usageMeter.begin();
    await this.prepareModels(key, settings, log);
    try {
      return await this.runStep(key, run, settings, log);
    } finally {
      this.modelRouter.clear();
      const { calls } = this.usageMeter.end();
      if (calls.length) {
        const line = formatUsageLine(calls);
        console.info(`[agent-tokens] ${key} · ${line}`);
        log(line);
      }
    }
  }

  /** Catálogo real de la cuenta (api.githubcopilot.com/models vía el backend), cacheado 10 min. */
  private catalog: { at: number; value: ModelCatalog } | null = null;

  /** Consulta el catálogo de la cuenta. Con force ignora la caché (botón de diagnóstico). */
  async fetchCatalog(force = false): Promise<ModelCatalog> {
    if (!force && this.catalog && Date.now() - this.catalog.at < 10 * 60_000) return this.catalog.value;
    let value: ModelCatalog;
    try {
      const response = await firstValueFrom(this.modelsIntegration.listModels());
      value = {
        models: (response?.models || []).map((m) => ({ ...m, displayName: m.displayName })).filter((m) => m.id),
        selectedModel: response?.selectedModel ?? null,
        verified: response?.source === 'copilot',
        error: response?.error,
      };
    } catch (error: any) {
      value = { models: [], selectedModel: null, verified: false, error: error?.error?.message || error?.message || 'No se pudo consultar el catálogo.' };
    }
    this.catalog = { at: Date.now(), value };
    return value;
  }

  /** Quita de los parámetros los modelos guardados que ya no existen en la cuenta (y lo persiste). */
  async validateStageModels(settings: AgentSettings): Promise<{ settings: AgentSettings; removed: string[] }> {
    const catalog = await this.fetchCatalog();
    const { models, removed } = cleanStageModels(settings.stageModels, catalog);
    if (!removed.length) return { settings, removed };
    const cleaned = { ...settings, stageModels: models };
    try { await this.saveSettings(cleaned); } catch { /* se corrige en memoria aunque no se pueda guardar */ }
    return { settings: cleaned, removed };
  }

  private static readonly STEP_STAGES: Partial<Record<AgentStepKey, AiStage[]>> = {
    criteria: ['criteria'],
    code: ['code', 'qa_data'],
    scenarios: ['scenarios'],
    judge: ['judge', 'repair'],
    sections: ['sections'],
    risks: ['risks'],
  };

  /** Fija el catálogo real y deja en el registro del paso qué modelo usa cada etapa y por qué. */
  private async prepareModels(key: AgentStepKey, settings: AgentSettings, log: AgentLogger): Promise<void> {
    const catalog = await this.fetchCatalog();
    this.modelRouter.configure(settings.stageModels, catalog);
    for (const stage of AgentModeService.STEP_STAGES[key] || []) {
      const choice = this.modelRouter.choice(stage);
      log(`Modelo (${stage}): ${choice.model || `${catalog.selectedModel || 'el de la conexión'} (conexión)`} · ${choice.reason}`);
    }
  }

  /** Modo manual: mismos modelos por etapa que el agente (Parámetros del agente) y el catálogo de la cuenta. */
  async prepareManualModels(): Promise<void> {
    try {
      const [settings, catalog] = await Promise.all([this.loadSettings(), this.fetchCatalog()]);
      this.modelRouter.configure(settings.stageModels, catalog);
    } catch { /* sin parámetros: se usa el modelo de la conexión */ }
  }

  /** Para el diagnóstico de Parámetros: catálogo de la cuenta y modelo que se usaría en cada etapa. */
  async diagnoseModels(settings: AgentSettings): Promise<{ catalog: ModelCatalog; choices: { stage: AiStage; label: string; model: string; reason: string }[] }> {
    const catalog = await this.fetchCatalog(true);
    const choices = AI_STAGES.map((def) => {
      const c = chooseStageModel(def.key, settings.stageModels, catalog);
      return { stage: def.key, label: def.label, model: c.model || catalog.selectedModel || '', reason: c.reason };
    });
    return { catalog, choices };
  }

  private runStep(key: AgentStepKey, run: AgentRun, settings: AgentSettings, log: AgentLogger): Promise<AgentStepResult> {
    switch (key) {
      case 'hu': return this.stepImportHu(run, log);
      case 'criteria': return this.stepCriteria(run, log);
      case 'code': return this.stepCode(run, log);
      case 'scenarios': return this.stepScenarios(run, log);
      case 'judge': return this.stepJudge(run, settings, log);
      case 'plan': return this.stepPlan(run, settings, log);
      case 'risks': return this.stepRisks(run, settings, log);
      case 'sections': return this.stepSections(run, log);
      case 'publish': return this.stepPublish(run, settings, log);
      case 'matrix': return this.stepMatrix(run, log);
      case 'verify': return this.stepVerify(run, settings, log);
      default: throw new AgentFatalError(`Paso desconocido: ${key}`);
    }
  }

  private async stepImportHu(run: AgentRun, log: AgentLogger): Promise<AgentStepResult> {
    log(`Importando la HU ${run.huId} desde Azure DevOps…`);
    const story = await firstValueFrom(this.azureIntegration.importUserStory(Number(run.huId)));
    const hu: AgentHu = {
      id: String(story.id),
      title: story.title || '',
      sprint: story.sprint || '',
      description: story.description || '',
      acceptanceCriteria: story.acceptanceCriteria || '',
    };
    if (!hu.description.trim() && !hu.acceptanceCriteria.trim()) {
      throw new AgentFatalError('La HU no tiene descripción ni criterios de aceptación.');
    }
    return { context: { hu }, summary: `${hu.title || 'HU ' + hu.id}${hu.sprint ? ' · ' + hu.sprint : ''}` };
  }

  private async stepCriteria(run: AgentRun, log: AgentLogger): Promise<AgentStepResult> {
    const hu = this.requireHu(run);
    const raw = hu.acceptanceCriteria.trim();
    if (!raw) {
      log('La HU no tiene criterios: se usará solo la descripción.');
      return { context: { criteria: '' }, summary: 'Sin criterios en la HU' };
    }
    if (isNormalizedCriteria(raw)) return { context: { criteria: raw }, summary: 'Criterios ya normalizados' };
    // Misma HU, mismos criterios en Azure y mismo prompt → misma lista: se reutiliza la última interpretación.
    const criteriaKey = criteriaCacheKey(raw, AGENT_CRITERIA_PROMPT_VERSION);
    const previous = await this.previousCriteria(run, criteriaKey);
    if (previous) {
      const count = criteriaIds(previous.criteria).length;
      log(`Se reutiliza la interpretación de la corrida del ${previous.date} (los criterios en Azure no cambiaron): ${count} criterios.`);
      return { context: { criteria: previous.criteria, criteriaKey, criteriaDoubts: previous.doubts }, summary: `${count} criterios (reutilizados)${previous.doubts.length ? ` · ${previous.doubts.length} duda(s)` : ''}` };
    }
    log('Copilot interpreta los criterios…');
    this.modelRouter.use('criteria');
    const text = await this.codeExplorer.complete([
      { role: 'system', content: AGENT_CRITERIA_SYSTEM },
      { role: 'user', content: AGENT_CRITERIA_USER(hu.description, raw) },
    ], COPILOT_PROVIDER);
    const groups = parseNormalizedCriteria(text);
    const criteria = formatNormalizedCriteria(groups) || raw;
    const doubts = doubtsOfCriteria(groups);
    const count = criteriaIds(criteria).length;
    const normalized = criteria !== raw;
    doubts.forEach((d) => log(`❓ Duda para el funcional (${d.id}): ${d.question}`));
    return {
      context: { criteria, criteriaDoubts: doubts, ...(normalized ? { criteriaKey } : {}) },
      summary: count ? `${count} criterios${doubts.length ? ` · ${doubts.length} duda(s)` : ''}` : 'Criterios originales',
    };
  }

  /** Última interpretación guardada para la misma HU con la misma clave (criterios + versión del prompt). */
  private async previousCriteria(run: AgentRun, key: string): Promise<{ criteria: string; date: string; doubts: AgentCriterionDoubt[] } | null> {
    try {
      const { data, error } = await this.db
        .from('agent_runs')
        .select('id, created_at, context')
        .eq('hu_id', run.huId)
        .neq('id', run.id)
        .order('created_at', { ascending: false })
        .limit(10);
      if (error) return null;
      const hit = (data || []).find((row: any) => row?.context?.criteriaKey === key && isNormalizedCriteria(String(row?.context?.criteria || '')));
      if (!hit) return null;
      const d = new Date(hit.created_at);
      const date = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      return { criteria: String(hit.context.criteria), date, doubts: Array.isArray(hit.context.criteriaDoubts) ? hit.context.criteriaDoubts : [] };
    } catch {
      return null;
    }
  }

  private async stepCode(run: AgentRun, log: AgentLogger): Promise<AgentStepResult> {
    const hu = this.requireHu(run);
    if (run.context.source === 'criteria') {
      log('Elegiste generar solo con los criterios de aceptación: no se lee el código.');
      return { summary: 'Omitido: escenarios solo con criterios', skipped: true };
    }
    this.modelRouter.use('code');
    const events = this.codeExplorer.explore({
      target: null,
      workItemId: Number(hu.id),
      mode: 'criteria-code',
      description: hu.description,
      acceptanceCriteria: run.context.criteria || hu.acceptanceCriteria,
      userRequest: '',
      providerId: COPILOT_PROVIDER,
    });
    let context = '';
    let files: string[] = [];
    await new Promise<void>((resolve, reject) => {
      events.subscribe({
        next: (event) => {
          log(event.message);
          if (event.type === 'done' && event.context) {
            context = event.context;
            files = event.filesReviewed || [];
          }
        },
        error: reject,
        complete: () => resolve(),
      });
    });
    if (!context.trim()) throw new Error('El agente de código no devolvió contexto.');
    // Igual que el modo manual: si el interruptor "Datos QA" está activo, se agregan al contexto de código.
    const qaData = await this.fetchQaData(context, log);
    const full = [context.trim(), qaData.trim()].filter(Boolean).join('\n\n');
    return {
      context: { codeContext: full, codeFiles: files },
      summary: `${files.length} archivo(s) revisados${qaData ? ' · con datos QA' : ''}`,
    };
  }

  /** Datos reales de la BD de QA (mismo interruptor y mismas consultas que "Generar planes"). Un fallo no bloquea. */
  private async fetchQaData(codeContext: string, log: AgentLogger): Promise<string> {
    let enabled = false;
    // Búsqueda de datos en la BD de QA retirada: siempre apagada.
    if (!enabled) return '';
    try {
      log('Armando consultas de datos QA…');
      this.modelRouter.use('qa_data');
      const queries = await this.codeExplorer.buildQaDataQueries(codeContext, COPILOT_PROVIDER);
      if (!queries.length) { log('El contexto técnico no trae datos a buscar en QA.'); return ''; }
      log(`Consultando ${queries.length} dato(s) en la BD de QA (Azure, 1–2 min)…`);
      let status = await firstValueFrom(this.azureRepos.startQaData(queries, false));
      const deadline = Date.now() + 8 * 60_000;
      while (status.status !== 'done') {
        if (status.status === 'error') throw new Error(status.message || 'La consulta en Azure falló.');
        if (Date.now() > deadline) throw new Error('Azure tardó más de 8 minutos en devolver los datos.');
        await new Promise((resolve) => setTimeout(resolve, 10_000));
        status = await firstValueFrom(this.azureRepos.qaDataStatus(status.releaseId!, status.key!));
      }
      return status.result ? formatQaData(status.result) : '';
    } catch (error: any) {
      log(`Sin datos QA: ${error?.error?.message || error?.message || 'falló la consulta'}. Se continúa sin ellos.`);
      return '';
    }
  }

  private async stepScenarios(run: AgentRun, log: AgentLogger): Promise<AgentStepResult> {
    const hu = this.requireHu(run);
    const codeContext = run.context.codeContext || '';
    const criteria = this.generationCriteria(run);
    log(codeContext ? 'Generando escenarios con criterios + código…' : 'Generando escenarios con criterios…');
    this.modelRouter.use('scenarios');
    const result = await this.generateCases(hu, criteria, codeContext, this.agentRules(criteria), log);
    const source = codeContext ? 'criteria-code' : 'criteria';
    const scenarios = (result?.testCases || []).map((tc: any, i: number) => toAgentScenario(withTechnicalReference(tc, source), i));
    if (!scenarios.length) throw Object.assign(new Error('Copilot no devolvió escenarios.'), { retryable: true });
    return {
      context: { scenarios, scope: String(result?.scope || '').trim() },
      summary: `${scenarios.length} escenario(s)`,
    };
  }

  /**
   * Bucle de autoevaluación acotado: juez -> (si falta algo) corregir SOLO lo débil -> reevaluar.
   * Máximo MAX_REPAIR_ROUNDS correcciones; se detiene antes si ya cubre todo, si no hay fallas
   * concretas que corregir o si el puntaje no mejora. El juez de código (3 votos) no se repite aquí.
   */
  private async stepJudge(run: AgentRun, settings: AgentSettings, log: AgentLogger): Promise<AgentStepResult> {
    const hu = this.requireHu(run);
    const codeContext = run.context.codeContext || '';
    const criteria = this.generationCriteria(run);
    const threshold = settings.autoApproveThreshold || 85;
    let scenarios = run.context.scenarios || [];
    let repaired = 0;
    const rounds: AgentJudgeRound[] = [];
    let meterMark = 0;
    const roundTokens = (): string | undefined => {
      const calls = this.usageMeter.peek().slice(meterMark);
      meterMark += calls.length;
      return calls.length ? formatUsageLine(calls) : undefined;
    };

    // 0) Revisión determinista previa: criterios que ningún escenario declara cubrir (solo con código, como "Generar planes").
    const ids = criteriaIds(criteria);
    scenarios = this.enforcePerCriterion(ids, scenarios, log).scenarios;
    if (ids.length) log(`Cobertura por criterio (contada en código): ${coverageLine(criterionCoverage(ids, scenarios))}`);
    const gap0 = uncoveredCriteria(criteria, approvedScenarios(scenarios), codeContext);
    if (gap0.length && codeContext) {
      log(`Sin cobertura declarada: ${gap0.join(', ')}. Se generan solo los casos faltantes…`);
      const added = await this.generateGapScenarios(hu, criteria, codeContext, gap0, [], scenarios, log);
      scenarios = [...scenarios, ...added];
      repaired += added.length;
      log(`Se agregaron ${added.length} escenario(s).`);
    }

    const evaluate = async (list: AgentScenario[]) => {
      // El juez ve solo los escenarios de criterios; la regresión (código sin criterio) se revisa aparte.
      const all = approvedScenarios(list);
      const visible = all.filter((s) => !isRegressionScenario(s));
      this.modelRouter.use('judge');
      // El juez a veces devuelve JSON roto o cortado: se reintenta una vez y, si persiste, se sigue con
      // la revisión en código y se deja la decisión al usuario (puntaje bajo el umbral) en vez de fallar el paso.
      let verdict: ReturnType<typeof parseJudgeResponse> | null = null;
      for (let attempt = 1; attempt <= 2 && !verdict; attempt++) {
        try {
          const raw = await firstValueFrom(this.copilot.completeText([
            { role: 'system', content: JUDGE_SYSTEM_PROMPT },
            { role: 'user', content: buildJudgePrompt(hu, criteria, visible) },
          ], { temperature: 0, max_tokens: 3000, json: true, label: 'judge' }));
          verdict = parseJudgeResponse(raw);
        } catch (e: any) {
          log(`El juez no devolvió una respuesta válida (intento ${attempt}/2): ${e?.message || e}`);
        }
      }
      if (!verdict) {
        verdict = { score: 70, uncovered: [], issues: ['El juez de IA no respondió con un formato válido; revisa los escenarios manualmente.'], duplicates: [], weak: [] };
      }
      const stillMissing = uncoveredCriteria(criteria, all, codeContext);
      return { ...verdict, uncovered: Array.from(new Set([...verdict.uncovered, ...stillMissing])), visible };
    };

    log('Vuelta 0: Copilot evalúa la cobertura criterio por criterio…');
    let verdict = await evaluate(scenarios);
    rounds.push({ round: 0, score: verdict.score, uncovered: verdict.uncovered, added: repaired, removed: 0, tokens: roundTokens() });
    log(`Vuelta 0: ${verdict.score}/100${verdict.uncovered.length ? ` · sin cubrir: ${verdict.uncovered.join(', ')}` : ''}`);
    let stopReason = '';

    for (let round = 1; ; round++) {
      if (verdict.uncovered.length === 0 && verdict.score >= threshold) { stopReason = 'Cobertura completa y puntaje sobre el umbral.'; break; }
      if (round > MAX_REPAIR_ROUNDS) { stopReason = `Se alcanzó el máximo de ${MAX_REPAIR_ROUNDS} vuelta(s) de corrección.`; break; }
      const spent = AiUsageMeter.totalsOf(this.usageMeter.peek());
      if (spent.promptTokens + spent.completionTokens > JUDGE_TOKEN_BUDGET) { stopReason = `Se alcanzó el tope de ${JUDGE_TOKEN_BUDGET} tokens del bucle del juez.`; break; }

      // Solo la parte débil: criterios sin cubrir (se generan), duplicados seguros (se descartan)
      // y escenarios débiles señalados por el juez (se reescriben en su lugar, solo bajo el umbral).
      const dropIds = safeDuplicateIds(verdict.duplicates, verdict.visible);
      const gap = verdict.uncovered;
      const weak = verdict.score < threshold ? weakScenarioTargets(verdict.weak, verdict.visible, dropIds) : [];
      if (!gap.length && !dropIds.length && !weak.length) {
        stopReason = verdict.score < threshold
          ? `Puntaje bajo el umbral (${verdict.score} < ${threshold}), pero el juez no señaló escenarios concretos que corregir.`
          : 'El juez no señaló criterios sin cubrir ni duplicados que corregir.';
        break;
      }

      const parts = [
        gap.length ? `generar ${gap.join(', ')}` : '',
        weak.length ? `reescribir ${weak.length} escenario(s) débil(es): ${weak.map((w) => w.n).join(', ')}` : '',
        dropIds.length ? `descartar ${dropIds.length} duplicado(s)` : '',
      ].filter(Boolean);
      log(`Vuelta ${round}: se corrige solo lo débil (${parts.join('; ')}).`);
      weak.forEach((w) => log(`  · Escenario ${w.n}: ${w.reason}`));
      let candidate = scenarios.map((s) => dropIds.includes(s.id) ? { ...s, decision: 'rejected' as const } : s);
      let fixed = 0;
      if (weak.length) {
        const rewritten = await this.rewriteWeakScenarios(hu, criteria, weak, verdict.visible, candidate);
        candidate = rewritten.scenarios;
        fixed = rewritten.fixed;
      }
      let added: AgentScenario[] = [];
      if (gap.length) {
        added = await this.generateGapScenarios(hu, criteria, codeContext, gap, verdict.issues, candidate, log);
        candidate = [...candidate, ...added];
      }
      if (!added.length && !dropIds.length && !fixed) { stopReason = 'Copilot no aportó correcciones para lo señalado.'; roundTokens(); break; }

      const next = await evaluate(candidate);
      rounds.push({ round, score: next.score, uncovered: next.uncovered, added: added.length, removed: dropIds.length, fixed, tokens: roundTokens() });
      log(`Vuelta ${round}: ${next.score}/100${next.uncovered.length ? ` · sin cubrir: ${next.uncovered.join(', ')}` : ' · cobertura completa'}`);
      const improved = next.score > verdict.score || next.uncovered.length < verdict.uncovered.length;
      if (!improved) {
        stopReason = `La vuelta ${round} no mejoró el puntaje (${verdict.score} → ${next.score}); se conserva la versión anterior.`;
        break;
      }
      scenarios = candidate;
      repaired += added.length;
      verdict = next;
    }
    log(stopReason);
    verdict.issues.forEach((issue) => log(`• ${issue}`));
    scenarios = this.enforcePerCriterion(ids, scenarios, log).scenarios;
    scenarios = applyDoubtsToScenarios(run.context.criteriaDoubts || [], scenarios);
    const coverage = ids.length ? criterionCoverage(ids, scenarios) : undefined;
    if (coverage) log(`Cobertura final por criterio: ${coverageLine(coverage)}`);
    const outOfScope = outOfScopeScenarios(ids, scenarios).map((s) => `${s.title} (${s.coveredCriteria.join(', ') || 'sin criterio'})`);
    if (outOfScope.length) log(`Fuera de los criterios de la HU (impide la aprobación automática): ${outOfScope.join(' | ')}`);
    const vueltas = rounds.length - 1;
    return {
      context: { scenarios, judge: { score: verdict.score, uncovered: verdict.uncovered, issues: verdict.issues, repaired, rounds, stopReason, coverage, outOfScope } },
      summary: `${verdict.score}/100 · ${vueltas} vuelta(s) de corrección${verdict.uncovered.length ? ` · sin cubrir: ${verdict.uncovered.join(', ')}` : ' · cobertura completa'}${outOfScope.length ? ` · ${outOfScope.length} fuera de los criterios` : ''}`,
    };
  }

  /** Reescribe en su lugar SOLO los escenarios que el juez marcó como débiles (mismo id, criterio y tipo). */
  private async rewriteWeakScenarios(
    hu: AgentHu, criteria: string, targets: { id: string; n: number; reason: string }[],
    visible: readonly AgentScenario[], all: AgentScenario[],
  ): Promise<{ scenarios: AgentScenario[]; fixed: number }> {
    this.modelRouter.use('repair');
    const raw = await firstValueFrom(this.copilot.completeText([
      { role: 'system', content: REWRITE_SYSTEM_PROMPT },
      { role: 'user', content: buildRewritePrompt(hu, criteria, targets, visible) },
    ], { temperature: 0.2, max_tokens: rewriteMaxTokens(targets.length), json: true, label: 'rewrite' }));
    return applyRewrites(raw, targets, all);
  }

  /** Genera SOLO escenarios para criterios sin cubrir, con las fallas del juez como guía. */
  private async generateGapScenarios(
    hu: AgentHu, criteria: string, codeContext: string, gap: string[], issues: readonly string[],
    existing: readonly AgentScenario[], log: AgentLogger,
  ): Promise<AgentScenario[]> {
    this.modelRouter.use('repair');
    const titles = approvedScenarios(existing).map((s) => s.title);
    const request = `${this.agentRules(criteria)} ${coverageRepairRequest(gap, titles)}${buildRepairFeedback(issues)}`.trim();
    const extra = await this.generateCases(hu, criteria, codeContext, request, log);
    return casesCoveringGap(extra?.testCases, gap)
      .map((tc: any, i: number) => toAgentScenario(withTechnicalReference(tc, codeContext ? 'criteria-code' : 'criteria'), existing.length + i));
  }

  private async stepPlan(run: AgentRun, settings: AgentSettings, log: AgentLogger): Promise<AgentStepResult> {
    this.assertNotProtected(run.azurePlanId, settings);
    log(`Validando el plan ${run.azurePlanId} en Azure DevOps…`);
    const info = await this.azureEvidence.validateTestPlan(run.azurePlanId);
    return {
      context: { plan: { planId: info.planId, title: info.planTitle, state: info.planState, areaPath: info.areaPath, url: workItemHtmlUrl(info.sourceUrl) } },
      summary: `${info.planTitle} (${info.planState})`,
    };
  }

  private async stepSections(run: AgentRun, log: AgentLogger): Promise<AgentStepResult> {
    const hu = this.requireHu(run);
    const config = await this.generalSections.ready();
    const summary = this.huSummary(run, approvedScenarios(run.context.scenarios).map((s) => s.title));
    const names: [keyof Pick<NonNullable<AgentRunContext['sections']>, 'outOfScope' | 'strategy' | 'limitations' | 'assumptions'>, string][] = [
      ['outOfScope', 'Fuera del Alcance'],
      ['strategy', 'Estrategia'],
      ['limitations', 'Limitaciones'],
      ['assumptions', 'Supuestos'],
    ];
    const generated: Record<string, string> = {};
    this.modelRouter.use('sections');
    for (const [key, name] of names) {
      log(`Copilot redacta "${name}"…`);
      const input = key === 'assumptions' ? summary + doubtsBlock(run.context.criteriaDoubts || [], run.context.scenarios || []) : summary;
      const text = await firstValueFrom(this.copilot.generateEnhancedStaticSectionContent(name, '', input, 1));
      generated[key] = compactStaticSectionText(text, 1);
    }
    const sections = {
      planTitle: buildPlanTitle(config.planTitleTemplate, hu.id, hu.sprint),
      repositoryLink: config.repositoryLink,
      teamContent: config.teamContent,
      outOfScope: generated['outOfScope'],
      strategy: generated['strategy'],
      limitations: generated['limitations'],
      assumptions: generated['assumptions'],
    };
    return { context: { sections }, summary: sections.planTitle };
  }

  /** Asociar plan y publicar: valida el plan (y que no esté protegido) y luego lo actualiza. */
  private async stepPublish(run: AgentRun, settings: AgentSettings, log: AgentLogger): Promise<AgentStepResult> {
    const sections = run.context.sections;
    if (!sections) throw new AgentFatalError('Faltan las secciones generales.');
    const planStep = await this.stepPlan(run, settings, log);
    const plan = planStep.context!.plan!;
    run.context.plan = plan;
    log(`Plan asociado: ${planStep.summary}`);

    // Respaldo de lo que había, para poder revertir a mano si hace falta.
    const backupRefs = ['System.Title', 'System.Description', ...Object.keys(settings.fieldValues)];
    const current = await this.azureEvidence.getWorkItemFields(run.azurePlanId);
    const previousFields = backupRefs.reduce<Record<string, unknown>>((acc, ref) => ({ ...acc, [ref]: current[ref] ?? null }), {});
    log('Respaldo de la descripción y campos actuales guardado.');

    const html = buildPlanDescriptionHtml(run.context);
    const fields = { ...settings.fieldValues };
    log(`Publicando descripción (${Math.round(html.length / 1024)} KB) y ${Object.keys(fields).length} campo(s)…`);
    const response = await this.azureEvidence.updateTestPlanFields(run.azurePlanId, sections.planTitle, html, fields);
    return {
      context: {
        plan,
        publish: {
          previousTitle: String(current['System.Title'] || ''),
          previousDescription: String(current['System.Description'] || ''),
          previousFields,
          title: sections.planTitle,
          fields,
          rev: response?.rev,
        },
      },
      summary: `Plan ${run.azurePlanId} actualizado${response?.rev ? ` (rev ${response.rev})` : ''}`,
    };
  }

  /**
   * Único paso de riesgos: Copilot los genera y se crean en el plugin de Riesgos del plan
   * (Matriz de Riesgos). No se escriben en la descripción del plan.
   */
  private async stepRisks(run: AgentRun, settings: AgentSettings, log: AgentLogger): Promise<AgentStepResult> {
    this.assertNotProtected(run.azurePlanId, settings);
    const config = settings.riskMatrix;
    // Se valida antes de gastar llamadas de Copilot.
    if (config.enabled) {
      const missing = riskMatrixMissing(config);
      if (missing.length) throw new AgentFatalError(`Falta configurar en Parámetros: ${missing.join(', ')}.`);
    }

    // Si un intento anterior generó los riesgos pero falló al crearlos, se reutilizan (evita duplicados en el plugin).
    let risks = this.pendingRisks.get(run.id) || [];
    if (!risks.length) {
      const hu = this.requireHu(run);
      const titles = approvedScenarios(run.context.scenarios).map((s) => s.title);
      const scenarios = buildScenarioOptionsForRisk([{ id: hu.id, detailedTestCases: titles.map((title) => ({ title })) }]);
      const summary = this.huSummary(run, titles);
      this.modelRouter.use('risks');
      for (let i = 0; i < RISK_COUNT; i++) {
        log(`Copilot genera el riesgo ${i + 1} de ${RISK_COUNT}…`);
        const raw = await firstValueFrom(this.copilot.generateRiskStrategy(summary, scenarios, 1, risks.map(riskSentence)));
        const risk = toAgentRisk(raw);
        const duplicated = risks.some((r) => r.probabilidadDe.toLowerCase() === risk.probabilidadDe.toLowerCase());
        if (duplicated) {
          log('No hay otro riesgo sustentado distinto: se deja uno.');
          break;
        }
        risks.push(risk);
      }
      this.pendingRisks.set(run.id, risks);
    }

    if (!config.enabled) {
      this.pendingRisks.delete(run.id);
      log('El plugin de Riesgos está desactivado en Parámetros del agente: usa el botón Copiar.');
      return { context: { risks }, summary: `${risks.length} riesgo(s) · plugin desactivado` };
    }
    if (!risks.length) return { context: { risks }, summary: 'No hay riesgos para crear', skipped: true };

    const payloads = buildRiskMatrixPayloads(risks, run.azurePlanId, config);
    log(`Creando ${payloads.length} riesgo(s) en el plugin de Riesgos del plan ${run.azurePlanId}…`);
    let result: { created: string[]; skipped: string[] };
    try {
      result = await this.azureEvidence.createRiskMatrixEntries(run.azurePlanId, payloads);
    } catch (error: any) {
      const message = error?.error?.message || error?.message || 'Error al llamar la Matriz de Riesgos.';
      // 501 (sin clave) y 424 (clave rechazada) no se arreglan reintentando.
      if (error?.status === 501 || error?.status === 424 || error?.status === 400) throw new AgentFatalError(message);
      throw Object.assign(new Error(message), { status: error?.status });
    }
    this.pendingRisks.delete(run.id);
    if (result.skipped.length) log(`${result.skipped.length} riesgo(s) ya existían en el plan: no se duplicaron.`);
    return {
      context: { risks, riskSync: { created: result.created.length, skipped: result.skipped.length } },
      summary: `${result.created.length} riesgo(s) creados en el plugin${result.skipped.length ? ` · ${result.skipped.length} ya existían` : ''}`,
    };
  }

  /** Matriz de ejecución .docx: el mismo exportador de «Exportar como .docx» en Ver escenarios. */
  async downloadMatrix(run: AgentRun): Promise<number> {
    const cases = approvedScenarios(run.context.scenarios || []);
    if (!cases.length) throw new Error('No hay escenarios aprobados para la matriz.');
    const hu = run.context.hu;
    await this.exportService.exportToDOCX({
      id: String(hu?.id ?? run.huId),
      title: hu?.title || `HU ${run.huId}`,
      sprint: hu?.sprint || '',
      originalInput: { generationMode: 'text', description: hu?.description || '', acceptanceCriteria: hu?.acceptanceCriteria || '' },
      detailedTestCases: cases.map((sc) => ({ title: sc.title, preconditions: sc.preconditions, steps: sc.steps, expectedResults: sc.expectedResults, coveredCriteria: sc.coveredCriteria })),
    } as HUData);
    return cases.length;
  }

  private async stepMatrix(run: AgentRun, log: AgentLogger): Promise<AgentStepResult> {
    log('Generando la matriz de ejecución (.docx)…');
    const n = await this.downloadMatrix(run);
    return { summary: `Matriz .docx descargada con ${n} escenario(s)` };
  }

  private async stepVerify(run: AgentRun, settings: AgentSettings, log: AgentLogger): Promise<AgentStepResult> {
    const publish = run.context.publish;
    if (!publish) throw new AgentFatalError('No hay publicación que verificar.');
    log('Releyendo el plan en Azure…');
    const fields = await this.azureEvidence.getWorkItemFields(run.azurePlanId);
    const problems = verifyPublishedPlan({
      title: publish.title,
      scenarioTitles: approvedScenarios(run.context.scenarios).map((s) => s.title),
      fields: publish.fields,
    }, fields);
    if (problems.length) {
      problems.forEach((p) => log(`✗ ${p}`));
      throw new AgentFatalError(`La verificación encontró ${problems.length} diferencia(s).`);
    }
    return { summary: 'Todo lo publicado quedó en Azure' };
  }

  // -------------------------------------------------------------------------
  // Utilidades
  // -------------------------------------------------------------------------

  private async generateCases(hu: AgentHu, criteria: string, codeContext: string, request: string, log: AgentLogger): Promise<any> {
    const stream: Observable<any> = this.copilot.generateTestCasesSmartStream(
      hu.description, criteria, AUTO_TECHNIQUE, request, codeContext, codeContext ? 'criteria-code' : 'criteria', true);
    let lastReport = 0;
    const event = await firstValueFrom(stream.pipe(
      filter((e: any) => {
        const size = (e?.content || '').length;
        if (size - lastReport > 4000) {
          lastReport = size;
          log(`Recibiendo respuesta… ${Math.round(size / 1024)} KB`);
        }
        return !!e?.done;
      }),
      last(),
    ));
    const parsed = parseStreamResult(event?.content || '');
    if (!parsed || !Array.isArray(parsed.testCases)) {
      throw Object.assign(new Error('La respuesta de Copilot llegó incompleta o con formato inválido.'), { retryable: true });
    }
    return parsed;
  }

  /**
   * Criterios que se envían al generador y al juez: la lista interpretada CA-xx siempre que exista
   * (como el MCPSAF: desde la fase 0 esos son los criterios de todas las fases), para que el
   * generador, el juez y el conteo por criterio usen los mismos ids.
   */
  /** Reglas del agente para el generador, solo si los criterios vienen numerados. */
  private agentRules(criteria: string): string {
    return criteriaIds(criteria).length ? AGENT_GENERATION_RULES : '';
  }

  /** Aplica en código «máximo un positivo y un negativo por criterio» (sin IA). */
  private enforcePerCriterion(ids: string[], scenarios: AgentScenario[], log: AgentLogger): { scenarios: AgentScenario[]; removed: number } {
    if (!ids.length) return { scenarios, removed: 0 };
    const over = overLimitScenarioIds(ids, scenarios);
    if (!over.length) return { scenarios, removed: 0 };
    log(`Regla por criterio: se descartan ${over.length} escenario(s) que repiten positivo o negativo de un mismo criterio.`);
    return { scenarios: scenarios.map((s) => over.includes(s.id) ? { ...s, decision: 'rejected' as const } : s), removed: over.length };
  }

  private generationCriteria(run: AgentRun): string {
    const hu = this.requireHu(run);
    return run.context.criteria || hu.acceptanceCriteria;
  }

  /** Mismo resumen que usa el modo manual para secciones generales y riesgos (getHuSummaryForAI). */
  private huSummary(run: AgentRun, scenarioTitles: string[] = []): string {
    const hu = this.requireHu(run);
    return this.mapper.getHuSummaryForAI([{
      id: hu.id,
      title: hu.title,
      sprint: hu.sprint,
      originalInput: {
        description: hu.description,
        acceptanceCriteria: this.generationCriteria(run),
        selectedTechnique: AUTO_TECHNIQUE,
      },
      detailedTestCases: scenarioTitles.map((title) => ({ title })),
    } as any]);
  }

  private requireHu(run: AgentRun): AgentHu {
    if (!run.context.hu) throw new AgentFatalError('Falta la HU: vuelve a ejecutar desde "Importar HU".');
    return run.context.hu;
  }

  private assertNotProtected(planId: string, settings: AgentSettings): void {
    if (isProtectedPlan(planId, settings)) {
      throw new AgentFatalError(`El plan ${planId} está protegido: el agente no lo modifica.`);
    }
  }

  private toRun(row: any, steps: any[]): AgentRun {
    const byKey = new Map(steps.map((s: any) => [s.step_key, s]));
    return {
      id: row.id,
      huId: row.hu_id,
      azurePlanId: row.azure_plan_id,
      mode: row.mode,
      status: row.status,
      currentStep: row.current_step,
      huTitle: row.hu_title,
      judgeScore: row.judge_score,
      context: (row.context || {}) as AgentRunContext,
      error: row.error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      finishedAt: row.finished_at,
      steps: createInitialSteps().map((base) => {
        const s = byKey.get(base.key);
        return s ? {
          key: base.key,
          status: s.status,
          attempt: s.attempt || 0,
          summary: s.summary,
          log: s.log || [],
          error: s.error,
          startedAt: s.started_at,
          finishedAt: s.finished_at,
        } : base;
      }),
    };
  }

  /** Escenarios editados por el usuario durante la aprobación. */
  async updateScenarios(run: AgentRun, scenarios: AgentScenario[]): Promise<void> {
    run.context = { ...run.context, scenarios };
    await this.saveRun(run);
  }
}

function toRiskMatrixConfig(raw: unknown): RiskMatrixConfig {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Partial<RiskMatrixConfig>;
  return {
    enabled: value.enabled === true,
    appCode: String(value.appCode ?? EMPTY_RISK_MATRIX.appCode),
    repositoryName: String(value.repositoryName ?? EMPTY_RISK_MATRIX.repositoryName),
    repositoryTable: String(value.repositoryTable ?? EMPTY_RISK_MATRIX.repositoryTable),
    responsible: String(value.responsible ?? EMPTY_RISK_MATRIX.responsible),
  };
}
