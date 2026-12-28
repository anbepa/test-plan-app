import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { API, apiUrl } from '@core/http/api-config';
import { RiskMatrixUploadService } from '@domain/usecases/plan/risk-matrix-upload.service';
import type {
  QaAzureReader,
  QaAzureWriter,
  QaCreatedTestPlan,
  QaGitBranch,
  QaGitChange,
  QaPipelineDiagnosis,
  QaPipelineRun,
  QaReleaseDiagnosis,
  QaReleaseLog,
  QaAutomationDesk,
  QaAutomationFile,
  QaAutomationIndex,
  QaAutomationValidation,
  QaAutomationBuild,
  QaStabilizationResult,
  QaStabilizationRun,
  QaHuTestPlans,
  QaReleaseLogQuery,
  QaReleaseRun,
  QaTestPlanDetail,
  QaTestPlanSummary,
  QaWorkItemDetail,
  QaWorkItemQuery,
  QaWorkItemList,
} from '@core/ai/qa-agent/qa-agent.models';

/**
 * Lecturas y escrituras de Azure DevOps para el Agente de QA (work items y Test Plans) a través de
 * la función `api/integrations/azure-devops/devops/*`. El PAT nunca llega al navegador: lo usa el
 * backend. Las escrituras solo se llaman después de que el usuario las aprobó en el chat.
 * El token de sesión lo agrega `authInterceptor`.
 */
@Injectable()
export class AzureTestPlansService implements QaAzureReader, QaAzureWriter, QaAutomationDesk {
  private readonly http = inject(HttpClient);
  private readonly riskUpload = inject(RiskMatrixUploadService);
  private readonly baseUrl = `${apiUrl(API.azureDevOps)}/devops`;

  apiGet(route: string): Promise<unknown> {
    return this.get<{ data: unknown }>('api', toParams({ route })).then((r) => r.data);
  }

  async queryWorkItems(query: string, top?: number): Promise<QaWorkItemList> {
    try {
      return await firstValueFrom(this.http.post<QaWorkItemList>(`${this.baseUrl}/wiql`, { query, top }));
    } catch (error: unknown) {
      throw new Error(backendMessage(error));
    }
  }

  pipelineRun(buildId: number, project?: string): Promise<QaPipelineDiagnosis> {
    return this.get<QaPipelineDiagnosis>(`builds/${encodeURIComponent(String(buildId))}`, toParams({ project }));
  }

  pipelineRuns(filter: {
    definitionId?: number;
    branch?: string;
    top?: number;
    project?: string;
  }): Promise<{ project: string; builds: QaPipelineRun[] }> {
    return this.get('builds', toParams(filter));
  }

  releaseRun(releaseId: number, project?: string, environmentId?: number): Promise<QaReleaseDiagnosis> {
    return this.get<QaReleaseDiagnosis>(
      `releases/${encodeURIComponent(String(releaseId))}`,
      toParams({ project, environmentId }),
    );
  }

  releaseLog(releaseId: number, query: QaReleaseLogQuery): Promise<QaReleaseLog> {
    return this.get<QaReleaseLog>(`releases/${encodeURIComponent(String(releaseId))}/log`, toParams({ ...query }));
  }

  releaseRuns(filter: {
    definitionId?: number;
    top?: number;
    project?: string;
  }): Promise<{ project: string; releases: QaReleaseRun[] }> {
    return this.get('releases', toParams(filter));
  }

  searchWorkItems(query: QaWorkItemQuery): Promise<QaWorkItemList> {
    return this.get<QaWorkItemList>('work-items', toParams({ ...query }));
  }

  getWorkItem(id: number): Promise<QaWorkItemDetail> {
    return this.get<QaWorkItemDetail>(`work-items/${encodeURIComponent(String(id))}`);
  }

  searchTestPlans(filter: { name?: string; top?: number; project?: string }): Promise<QaTestPlanSummary[]> {
    return this.get<{ plans: QaTestPlanSummary[] }>('test-plans', toParams(filter)).then((r) => r.plans);
  }

  // ─── Automatización (Etapa 8) ─────────────────────────────────────────────

  automationIndex(ref?: string): Promise<QaAutomationIndex> {
    return this.get('automation/index', toParams({ ref }));
  }

  automationTree(dir?: string, ref?: string, recursive?: boolean) {
    return this.get<{ ref: string; path: string; files: string[]; dirs: string[] }>(
      'automation/tree',
      toParams({ dir, ref, recursive: recursive ? 'true' : undefined }),
    );
  }

  automationFile(file: string, ref?: string) {
    return this.get<{ path: string; ref: string; lines: number; content: string }>(
      'automation/file',
      toParams({ file, ref }),
    );
  }

  validateAutomation(files: QaAutomationFile[], huId?: number): Promise<QaAutomationValidation> {
    return this.send('POST', 'automation/validate', { files, huId });
  }

  automationBuilds(branch: string): Promise<{ branch: string; builds: QaAutomationBuild[] }> {
    return this.get('automation/builds', toParams({ branch }));
  }

  stabilizationResult(releaseId?: number): Promise<QaStabilizationResult> {
    return this.get('automation/result', toParams({ releaseId }));
  }

  createAutomationBranch(huId: number, functionName: string) {
    return this.send<{ branch: string; created: boolean; base: string; url?: string }>('POST', 'automation/branch', {
      huId,
      function: functionName,
    });
  }

  commitAutomation(input: { branch: string; message: string; files: QaAutomationFile[]; huId?: number }) {
    return this.send<{ branch: string; commit: string; files: string[]; url?: string; warnings?: string[] }>(
      'POST',
      'automation/commit',
      input,
    );
  }

  automationPullRequest(input: { branch: string; title: string; description?: string }) {
    return this.send<{ number: number; url?: string; draft: boolean; base: string }>(
      'POST',
      'automation/pull-request',
      input,
    );
  }

  runStabilization(branch: string, buildId?: number, onlyTag?: string): Promise<QaStabilizationRun> {
    return this.send('POST', 'automation/stabilize', { branch, buildId, onlyTag });
  }

  huTestPlans(huId: number, project?: string): Promise<QaHuTestPlans> {
    return this.get<QaHuTestPlans>(`work-items/${encodeURIComponent(String(huId))}/test-plans`, toParams({ project }));
  }

  getTestPlan(id: number, options: { includeCases: boolean; project?: string }): Promise<QaTestPlanDetail> {
    return this.get<QaTestPlanDetail>(
      `test-plans/${encodeURIComponent(String(id))}`,
      toParams({ includeCases: options.includeCases, project: options.project }),
    );
  }

  // ─── Escrituras ───────────────────────────────────────────────────────────

  attachFile(input: {
    workItemId: number;
    fileName: string;
    base64: string;
    comment?: string;
  }): Promise<{ workItemId: number; url: string }> {
    const { workItemId, ...body } = input;
    return this.send('POST', `work-items/${encodeURIComponent(String(workItemId))}/attachments`, body);
  }

  createTestPlan(input: {
    name: string;
    areaPath?: string;
    iteration?: string;
    project?: string;
  }): Promise<QaCreatedTestPlan> {
    return this.send<QaCreatedTestPlan>('POST', 'test-plans', input);
  }

  createTestSuite(input: {
    planId: number;
    name: string;
    parentSuiteId?: number;
    project?: string;
  }): Promise<{ id: number; name: string }> {
    const { planId, ...body } = input;
    return this.send('POST', `test-plans/${encodeURIComponent(String(planId))}/suites`, body);
  }

  addWorkItemLink(input: { workItemId: number; url: string; comment?: string }): Promise<{ workItemId: number }> {
    const { workItemId, ...body } = input;
    return this.send('POST', `work-items/${encodeURIComponent(String(workItemId))}/links`, body);
  }

  updateWorkItemFields(input: {
    workItemId: number;
    fields: Record<string, string>;
  }): Promise<{ workItemId: number; updated: string[] }> {
    return this.send('PATCH', `work-items/${encodeURIComponent(String(input.workItemId))}/fields`, {
      fields: input.fields,
    });
  }

  uploadRiskMatrix(input: { azurePlanId: number; appPlanId: string }): Promise<{ created: number; skipped: number }> {
    return this.riskUpload.upload(input.azurePlanId, input.appPlanId);
  }

  createBranch(input: { project: string; repository: string; name: string; from?: string }): Promise<QaGitBranch> {
    const { repository, ...body } = input;
    return this.send('POST', `git/${encodeURIComponent(repository)}/branches`, body);
  }

  pushChanges(input: {
    project: string;
    repository: string;
    branch: string;
    message: string;
    changes: QaGitChange[];
  }): Promise<{ branch: string; commit?: string; files: number }> {
    const { repository, ...body } = input;
    return this.send('POST', `git/${encodeURIComponent(repository)}/pushes`, body);
  }

  createPullRequest(input: {
    project: string;
    repository: string;
    source: string;
    target?: string;
    title: string;
    description?: string;
    draft?: boolean;
  }): Promise<{ id: number; source: string; target: string; draft: boolean; url?: string }> {
    const { repository, ...body } = input;
    return this.send('POST', `git/${encodeURIComponent(repository)}/pullrequests`, body);
  }

  private async get<T>(path: string, params?: HttpParams): Promise<T> {
    try {
      return await firstValueFrom(this.http.get<T>(`${this.baseUrl}/${path}`, { params }));
    } catch (error: unknown) {
      throw new Error(backendMessage(error));
    }
  }

  private async send<T>(method: 'POST' | 'PATCH', path: string, body: object): Promise<T> {
    try {
      return await firstValueFrom(this.http.request<T>(method, `${this.baseUrl}/${path}`, { body }));
    } catch (error: unknown) {
      throw new Error(backendMessage(error, 'No fue posible completar la acción en Azure DevOps.'));
    }
  }
}

function toParams(values: Record<string, string | number | boolean | undefined>): HttpParams {
  let params = new HttpParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== '') params = params.set(key, String(value));
  }
  return params;
}

/** Mensaje del backend (`{ message }` o `{ error }`) o uno genérico. */
export function backendMessage(error: unknown, fallback = 'No fue posible consultar Azure DevOps.'): string {
  const e = error as { status?: number; error?: { message?: unknown; error?: unknown } } | null;
  const message = [e?.error?.message, e?.error?.error].find((text) => typeof text === 'string' && text);
  if (message) return message as string;
  // Cuando corta el servidor (no la API), el cuerpo trae un objeto propio y no un mensaje para el usuario.
  if (e?.status === 504) return 'Azure DevOps tardó demasiado en responder.';
  if (e?.status === 401) return 'No hay conexión válida con Azure DevOps. Revísala en Configuración.';
  return fallback;
}
