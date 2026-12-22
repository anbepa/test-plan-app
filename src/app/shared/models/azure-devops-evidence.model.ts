/**
 * Modelo para gestión de evidencias en Azure DevOps
 * Incluye validación de planes, carga de archivos y vinculación
 */

// ─────────────────────────────────────────
// Estados del flujo
// ─────────────────────────────────────────

export enum EvidenceUploadState {
  IDLE = 'IDLE',
  VALIDATING_PLAN = 'VALIDATING_PLAN',
  PLAN_VALIDATED = 'PLAN_VALIDATED',
  GENERATING_SERENITY = 'GENERATING_SERENITY',
  WAITING_FOR_SERENITY = 'WAITING_FOR_SERENITY',
  COMPRESSING_EVIDENCE = 'COMPRESSING_EVIDENCE',
  UPLOADING_ATTACHMENT = 'UPLOADING_ATTACHMENT',
  LINKING_ATTACHMENT = 'LINKING_ATTACHMENT',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
  CANCELLED = 'CANCELLED',
}

// ─────────────────────────────────────────
// Validación de plan
// ─────────────────────────────────────────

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

// ─────────────────────────────────────────
// Compresión de ZIP
// ─────────────────────────────────────────

export interface CompressionProgress {
  phase: 'preparing' | 'validating' | 'compressing' | 'done';
  filesProcessed?: number;
  totalFiles?: number;
  currentFileName?: string;
}

export interface AttachmentUploadResponse {
  id: string;
  url: string;
  size?: number;
}

// ─────────────────────────────────────────
// Estado global del proceso
// ─────────────────────────────────────────

export interface EvidenceUploadProgress {
  state: EvidenceUploadState;
  error?: PlanValidationError | { code: string; message: string };
  validatedPlan?: ValidatedPlanInfo;
  serenityProgress?: {
    phase: string;
    statusMessage?: string;
    percentage?: number;
  };
  compressionProgress?: CompressionProgress;
  uploadProgress?: {
    percentage: number;
    uploaded?: number;
    total?: number;
  };
  attachmentUrl?: string;
  attachmentId?: string;
  resultMessage?: string;
}

export const DEFAULT_SERENITY_ZIP_NAME_TEMPLATE = 'Evidencia_{{planId}}_{{timestamp}}';

// Variables soportadas en la plantilla
export enum ZipNameVariable {
  PLAN_ID = 'planId',
  PLAN_TITLE = 'planTitle',
  TIMESTAMP = 'timestamp',
  EXECUTION_ID = 'executionId',
  ENVIRONMENT = 'environment',
  USER_STORY_ID = 'userStoryId',
}

export interface ZipNameResolutionContext {
  planId: string;
  planTitle: string;
  timestamp: string;
  executionId?: string;
  environment?: string;
  userStoryId?: string;
}

// ─────────────────────────────────────────
// Reintentos
// ─────────────────────────────────────────

export enum RetryableStep {
  PLAN_VALIDATION = 'PLAN_VALIDATION',
  SERENITY_GENERATION = 'SERENITY_GENERATION',
  COMPRESSION = 'COMPRESSION',
  ATTACHMENT_UPLOAD = 'ATTACHMENT_UPLOAD',
  ATTACHMENT_LINKING = 'ATTACHMENT_LINKING',
}

export interface RetryAttempt {
  step: RetryableStep;
  attempt: number;
  timestamp: number;
}
