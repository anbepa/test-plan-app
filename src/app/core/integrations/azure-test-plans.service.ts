import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { API, apiUrl } from '@core/http/api-config';
import type {
  QaAzureReader,
  QaTestPlanDetail,
  QaTestPlanSummary,
  QaWorkItemDetail,
  QaWorkItemQuery,
  QaWorkItemSummary,
} from '@core/ai/qa-agent/qa-agent.models';

/**
 * Lecturas de Azure DevOps para el Agente de QA (work items y Test Plans) a través de la función
 * `api/integrations/azure-devops/devops/*`. El PAT nunca llega al navegador: lo usa el backend.
 * El token de sesión lo agrega `authInterceptor`.
 */
@Injectable({ providedIn: 'root' })
export class AzureTestPlansService implements QaAzureReader {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = `${apiUrl(API.azureDevOps)}/devops`;

  searchWorkItems(query: QaWorkItemQuery): Promise<QaWorkItemSummary[]> {
    return this.get<{ items: QaWorkItemSummary[] }>('work-items', toParams({ ...query })).then((r) => r.items);
  }

  getWorkItem(id: number): Promise<QaWorkItemDetail> {
    return this.get<QaWorkItemDetail>(`work-items/${encodeURIComponent(String(id))}`);
  }

  searchTestPlans(filter: { name?: string; top?: number; project?: string }): Promise<QaTestPlanSummary[]> {
    return this.get<{ plans: QaTestPlanSummary[] }>('test-plans', toParams(filter)).then((r) => r.plans);
  }

  getTestPlan(id: number, options: { includeCases: boolean; project?: string }): Promise<QaTestPlanDetail> {
    return this.get<QaTestPlanDetail>(
      `test-plans/${encodeURIComponent(String(id))}`,
      toParams({ includeCases: options.includeCases, project: options.project }),
    );
  }

  private async get<T>(path: string, params?: HttpParams): Promise<T> {
    try {
      return await firstValueFrom(this.http.get<T>(`${this.baseUrl}/${path}`, { params }));
    } catch (error: unknown) {
      throw new Error(backendMessage(error));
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
export function backendMessage(error: unknown): string {
  const e = error as { status?: number; error?: { message?: string; error?: string } } | null;
  const message = e?.error?.message || e?.error?.error;
  if (message) return message;
  if (e?.status === 401) return 'No hay conexión válida con Azure DevOps. Revísala en Configuración.';
  return 'No fue posible consultar Azure DevOps.';
}
