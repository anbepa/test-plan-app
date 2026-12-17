import { environment } from '@env/environment';

/**
 * Rutas del backend propio, relativas a la URL base de la API.
 * Hoy la URL base es `/api` (funciones de Vercel); en la migración apuntará al BFF.
 */
export const API = {
  ai: {
    deepseek: '/deepseek-proxy',
    gemini: '/gemini-proxy',
    githubModelsChat: '/integrations/github-models/chat',
  },
  githubModels: '/integrations/github-models',
  azureDevOps: '/integrations/azure-devops',
  codeAgent: '/integrations/code-agent',
  serenityAzure: '/serenity-report-azure',
} as const;

const DEFAULT_API_BASE_URL = '/api';

/** URL base de la API propia, sin barra final. Por defecto `/api`. */
export function apiBaseUrl(): string {
  const configured = (environment as { apiBaseUrl?: string }).apiBaseUrl?.trim();
  return (configured || DEFAULT_API_BASE_URL).replace(/\/+$/, '');
}

/** Construye la URL completa de una ruta de la API propia (ej. `apiUrl(API.ai.deepseek)`). */
export function apiUrl(path: string): string {
  return `${apiBaseUrl()}${path.startsWith('/') ? path : `/${path}`}`;
}

/** Indica si una URL apunta a la API propia (relativa o absoluta). */
export function isOwnApiUrl(url: string): boolean {
  const base = apiBaseUrl();
  if (url.startsWith(base + '/') || url === base) return true;
  if (/^https?:\/\//i.test(base)) return false;
  try {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
    const parsed = new URL(url, origin);
    return parsed.origin === origin && (parsed.pathname.startsWith(base + '/') || parsed.pathname === base);
  } catch {
    return false;
  }
}
