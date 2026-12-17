import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { from, Observable, switchMap } from 'rxjs';
import { SessionService } from '@core/auth/session.service';
import {
  AzureDevOpsConnectionPayload,
  AzureDevOpsConnectionResponse,
  AzureDevOpsConnectionView,
  AzureDevOpsImportedUserStory,
  AzureDevOpsImportRequest,
} from '@shared/models/azure-devops.model';
import { API, apiUrl } from '@core/http/api-config';

@Injectable({
  providedIn: 'root',
})
export class AzureDevOpsIntegrationService {
  private http = inject(HttpClient);
  private readonly session = inject(SessionService);

  private readonly baseUrl = apiUrl(API.azureDevOps);

  saveConnection(payload: AzureDevOpsConnectionPayload): Observable<AzureDevOpsConnectionResponse> {
    return this.authorizedPost<AzureDevOpsConnectionResponse>(`${this.baseUrl}/connections`, payload);
  }

  validateConnection(organization?: string): Observable<AzureDevOpsConnectionResponse> {
    return this.authorizedPost<AzureDevOpsConnectionResponse>(`${this.baseUrl}/connections/validate`, {
      organization: organization?.trim() || undefined,
    });
  }

  getConnection(organization?: string): Observable<AzureDevOpsConnectionView | null> {
    const query = organization?.trim() ? `?organization=${encodeURIComponent(organization.trim())}` : '';
    return this.authorizedGet<AzureDevOpsConnectionView | null>(`${this.baseUrl}/connections${query}`);
  }

  disconnectConnection(organization: string): Observable<{ success: boolean }> {
    const query = `?organization=${encodeURIComponent(organization.trim())}`;
    return this.authorizedDelete<{ success: boolean }>(`${this.baseUrl}/connections${query}`);
  }

  importUserStory(userStoryId: number): Observable<AzureDevOpsImportedUserStory> {
    const payload: AzureDevOpsImportRequest = { userStoryId };
    return this.authorizedPost<AzureDevOpsImportedUserStory>(`${this.baseUrl}/work-items/import`, payload);
  }

  private authorizedGet<T>(url: string): Observable<T> {
    return this.withAuthHeaders().pipe(switchMap((headers) => this.http.get<T>(url, { headers })));
  }

  private authorizedPost<T>(url: string, body: unknown): Observable<T> {
    return this.withAuthHeaders().pipe(switchMap((headers) => this.http.post<T>(url, body, { headers })));
  }

  private authorizedDelete<T>(url: string): Observable<T> {
    return this.withAuthHeaders().pipe(switchMap((headers) => this.http.delete<T>(url, { headers })));
  }

  private withAuthHeaders(): Observable<HttpHeaders> {
    return from(this.buildAuthHeaders());
  }

  private async buildAuthHeaders(): Promise<HttpHeaders> {
    return this.session.authHeaders({}, { signOutOnFailure: true });
  }
}
