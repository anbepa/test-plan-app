// Modelo para la integración de "GitHub Models" (vía GitHub Copilot).
// La autenticación se realiza mediante el GitHub OAuth Device Flow: el usuario
// autoriza en github.com/login/device y el backend obtiene su token efímero.

export type GitHubModelsConnectionStatus = 'connected' | 'invalid' | 'expired' | 'disconnected';

export interface GitHubModelsConnectionResponse {
  id: string;
  status: GitHubModelsConnectionStatus;
  tokenHint: string;
  enabled: boolean;
  selectedModel: string | null;
  lastValidatedAt: string | null;
}

export interface GitHubModelsConnectionView extends GitHubModelsConnectionResponse {
  updatedAt?: string | null;
}

/** Item de modelo devuelto por el catálogo de GitHub Models. */
export interface GitHubModel {
  id: string;
  displayName: string;
  publisher?: string;
  family?: string;
  category?: string;
  multiplier?: number;
  preview?: boolean;
  streaming?: boolean;
  tools?: boolean;
  maxOutputTokens?: number;
  /** Niveles de esfuerzo que admite el modelo; no viene si no deja elegirlo. */
  efforts?: string[];
  /** El nivel que usa el modelo si el usuario no elige otro. */
  defaultEffort?: string;
}

export interface GitHubModelsListResponse {
  models: GitHubModel[];
  /** copilot = catálogo real de la cuenta; fallback = lista genérica sin verificar. */
  source?: 'copilot' | 'catalog' | 'fallback';
  error?: string;
  selectedModel?: string | null;
  /** Nivel de esfuerzo que el usuario guardó para cada modelo. */
  efforts?: Record<string, string>;
}

const EFFORT_LABELS: Record<string, string> = {
  none: 'Ninguno',
  minimal: 'Mínimo',
  low: 'Bajo',
  medium: 'Medio',
  high: 'Alto',
  xhigh: 'Muy alto',
  max: 'Máximo',
};

/** Nombre en español de un nivel de esfuerzo de Copilot. */
export function effortLabel(level: string): string {
  return EFFORT_LABELS[level] ?? level;
}

// ── Device Flow OAuth de GitHub ─────────────────────────────────────────────

/** Respuesta de /device/start: datos para que el usuario autorice en GitHub. */
export interface GitHubDeviceStartResponse {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

/** Respuesta de /device/poll mientras se espera la autorización del usuario. */
export interface GitHubDevicePollResponse {
  pending: boolean;
  slowDown?: boolean;
  connection?: GitHubModelsConnectionResponse;
}
