/** Planes de prueba de Azure DevOps: consulta, validación y adjuntos. */

export interface AzureDevOpsWorkItem {
  id: number;
  fields: {
    'System.Title': string;
    'System.Description'?: string;
    'System.AreaPath': string;
    'System.WorkItemType': string;
    'System.State': string;
    [key: string]: string | undefined;
  };
  _links?: {
    self?: { href: string };
  };
  url?: string;
  relations?: unknown[];
}

export interface ValidatedPlanInfo {
  planId: string;
  projectId: string;
  areaPath: string;
  planTitle: string;
  planDescription: string;
  workItemType: string;
  planState: string;
  sourceUrl?: string;
}

export interface PlanValidationError {
  code:
    | 'EMPTY_ID'
    | 'INVALID_FORMAT'
    | 'NOT_FOUND'
    | 'UNAUTHORIZED'
    | 'INVALID_RESPONSE'
    | 'NO_AREA_PATH'
    | 'CANNOT_EXTRACT_PROJECT_ID'
    | 'INVALID_WORK_ITEM_TYPE'
    | 'NETWORK_ERROR'
    | 'UNKNOWN';
  message: string;
}

export interface AttachmentUploadResponse {
  id: string;
  url: string;
  size?: number;
}
