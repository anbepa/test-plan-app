/** Lo que las reglas necesitan de afuera. Cada interfaz tiene hoy una implementación con Supabase. */
export type ConnectionStatus = 'connected' | 'invalid' | 'expired' | 'disconnected';

/** Usuario de la sesión de la app. */
export interface AuthenticatedUser {
  id: string;
  email?: string;
  /** Datos del propio usuario guardados en Supabase Auth (preferencias). */
  metadata?: Record<string, unknown>;
}

/** `fetch` de la plataforma: las reglas no abren conexiones por su cuenta. */
export type HttpFetch = typeof fetch;

// ---- Azure DevOps -----------------------------------------------------------

export interface AzureConnection {
  id: string;
  organization: string;
  status: ConnectionStatus;
  token_hint: string;
  last_validated_at: string | null;
  updated_at: string | null;
}

export interface AzureConnectionSecret extends AzureConnection {
  personal_access_token: string;
}

export interface AzureConnectionGateway {
  find(userId: string, organization?: string | null): Promise<AzureConnection | null>;
  findWithSecret(userId: string, organization?: string | null): Promise<AzureConnectionSecret | null>;
  save(userId: string, organization: string, token: string): Promise<AzureConnection>;
  updateStatus(userId: string, organization: string, status: ConnectionStatus): Promise<void>;
  remove(userId: string, organization: string): Promise<void>;
}

// ---- GitHub Copilot ---------------------------------------------------------

export interface CopilotConnection {
  id: string;
  user_id: string;
  enabled: boolean;
  selected_model: string | null;
  status: ConnectionStatus;
  token_hint: string;
  last_validated_at: string | null;
  updated_at: string | null;
}

export interface CopilotConnectionSecret extends CopilotConnection {
  token: string;
}

/** Lo que cambia al guardar; `null` deja el valor que ya tenía. */
export interface CopilotConnectionChanges {
  token?: string | null;
  enabled?: boolean | null;
  selectedModel?: string | null;
  status?: ConnectionStatus | null;
}

export interface CopilotConnectionGateway {
  find(userId: string): Promise<CopilotConnection | null>;
  findWithSecret(userId: string): Promise<CopilotConnectionSecret | null>;
  save(userId: string, changes: CopilotConnectionChanges): Promise<CopilotConnection>;
  updateStatus(userId: string, status: ConnectionStatus): Promise<void>;
  remove(userId: string): Promise<void>;
}

/** Clave de los datos del usuario (`AuthenticatedUser.metadata`) donde va el esfuerzo de cada modelo. */
export const EFFORTS_KEY = 'copilot_efforts';

export interface ModelEffortsGateway {
  /** Reemplaza el esfuerzo guardado de todos los modelos del usuario. */
  save(userId: string, efforts: Record<string, string>): Promise<void>;
}

// ---- Reporte Serenity -------------------------------------------------------

/** Configuración de Serenity que el usuario guardó (release de Azure DevOps). */
export interface SerenityConnectionSecret {
  azure_organization: string;
  azure_project: string;
  release_definition_id: number;
  pipeline_name: string;
  branch: string;
  personal_access_token: string;
}

export interface SerenityConfigGateway {
  findWithSecret(userId: string): Promise<SerenityConnectionSecret | null>;
}

export interface SerenityReportRow {
  id: string;
  artifact_download_url: string | null;
}

export interface SerenityReportGateway {
  /** El reporte, solo si es del usuario; `null` si no existe o no se pudo leer. */
  findForUser(reportId: string, userId: string): Promise<SerenityReportRow | null>;
  /** Reportes del usuario para esa ejecución (`null` = sin ejecución). */
  listPrevious(userId: string, executionId: string | null): Promise<SerenityReportRow[]>;
  removePrevious(userId: string, executionId: string | null): Promise<void>;
  savePending(report: { id: string; userId: string; executionId: string | null }): Promise<void>;
}

export interface FileStorageGateway {
  /** Falla si no se pudo subir. */
  upload(bucket: string, path: string, content: string, contentType: string): Promise<void>;
  /** Enlace firmado, o `null` si no se pudo firmar. */
  sign(bucket: string, path: string, expiresInSeconds: number): Promise<string | null>;
  remove(bucket: string, paths: string[]): Promise<void>;
}

// ---- Lectura de código en GitHub --------------------------------------------

/** Conexión de GitHub del usuario para leer repositorios (Configuración → GitHub). */
export interface GithubReposConnection {
  id: string;
  owner: string;
  repo_filter: string | null;
  enabled: boolean;
  status: ConnectionStatus;
  token_hint: string;
  last_validated_at: string | null;
  updated_at: string | null;
}

export interface GithubReposConnectionSecret extends GithubReposConnection {
  token: string;
}

export interface GithubReposConnectionGateway {
  findWithSecret(userId: string): Promise<GithubReposConnectionSecret | null>;
  /** `token: null` conserva el que ya estaba guardado. */
  save(
    userId: string,
    input: { owner: string; repoFilter: string; enabled: boolean; token: string | null; status: ConnectionStatus },
  ): Promise<GithubReposConnection | null>;
  /** Informativo: no falla si no se pudo marcar. */
  markExpired(userId: string): Promise<void>;
  remove(userId: string): Promise<void>;
}

/** Línea de interés de un repo (ver `_code-index.ts`). */
export interface CodeIndexLine {
  path: string;
  line: number;
  kind: string;
  object: string;
  text: string;
  layer: string;
  is_test: boolean;
  historic: boolean;
}

export interface CodeIndexRepoStatus {
  repo: string;
  branch: string;
  head_sha: string;
  lines?: number | null;
  indexed_at?: string | null;
}

export interface CodeIndexMatch {
  repo: string;
  branch: string;
  path: string;
  line: number;
  kind: string;
  layer?: string | null;
  text: string;
}

export interface CodeIndexGateway {
  insertLines(owner: string, repo: string, runId: string, lines: CodeIndexLine[]): Promise<void>;
  finishRepo(owner: string, repo: string, branch: string, runId: string, headSha: string, lines: number): Promise<void>;
  /** Repos indexados del dueño que empiezan por los prefijos. */
  status(owner: string, prefixes: string[]): Promise<CodeIndexRepoStatus[]>;
  search(owner: string, repos: string[], term: string, limit: number): Promise<CodeIndexMatch[]>;
}
