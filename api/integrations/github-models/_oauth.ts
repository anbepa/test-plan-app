/** Ingreso a GitHub con código de dispositivo (Device Flow) y validación del token. */
import { http } from '../../_http';
import { ApiError } from '../../_session';

// ---------------------------------------------------------------------------
// Device Flow OAuth de GitHub
// ---------------------------------------------------------------------------
const GH_DEVICE_CODE_URL = 'https://github.com/login/device/code';
const GH_ACCESS_TOKEN_URL = 'https://github.com/login/oauth/access_token';

// Client ID oficial de GitHub Copilot para editores (el mismo que usan
// VS Code / DBeaver / Copilot CLI). Es imprescindible usar este client_id
// en el Device Flow porque el endpoint /copilot_internal/v2/token SOLO acepta
// tokens emitidos por las OAuth Apps aprobadas de Copilot. Un OAuth App propio
// produce un token gho_ valido para api.github.com/user, pero Copilot lo rechaza
// con 401 aunque el usuario tenga suscripcion activa.
const GH_COPILOT_CLIENT_ID = 'Iv1.b507a08c87ecfe98';

function ghClientId(): string {
  return process.env['GITHUB_OAUTH_CLIENT_ID'] || GH_COPILOT_CLIENT_ID;
}
function ghScopes(): string {
  return process.env['GITHUB_MODELS_SCOPES'] || 'read:user';
}
export function ghTimeoutMs(): number {
  return Number(process.env['GITHUB_MODELS_TIMEOUT_MS'] || 15000);
}

export async function ghFetchJson(url: string, options: any = {}): Promise<{ ok: boolean; status: number; data: any }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), ghTimeoutMs());
  try {
    const response = await http.fetch(url, {
      ...options,
      headers: { Accept: 'application/json', ...(options.headers || {}) },
      signal: controller.signal as any,
    });
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, data };
  } catch (error: unknown) {
    if (String((error as Error)?.message || '').includes('aborted')) {
      throw new ApiError(504, 'La conexión con GitHub excedió el tiempo de espera.');
    }
    throw new ApiError(502, 'Error de conexión con GitHub.');
  } finally {
    clearTimeout(timeoutId);
  }
}

export interface DeviceStartResult {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export async function deviceStart(): Promise<DeviceStartResult> {
  const params = new URLSearchParams({ client_id: ghClientId(), scope: ghScopes() });
  const { ok, status, data } = await ghFetchJson(GH_DEVICE_CODE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  if (!ok || !data?.device_code) {
    const detail = data?.error_description || data?.error || `HTTP ${status}`;
    throw new ApiError(502, `GitHub no devolvió un device_code válido: ${detail}`, { status, githubResponse: data });
  }
  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUri: data.verification_uri || 'https://github.com/login/device',
    expiresIn: data.expires_in,
    interval: data.interval || 5,
  };
}

export interface DevicePollResult {
  pending: boolean;
  slowDown?: boolean;
  accessToken?: string;
  tokenType?: string;
  scope?: string;
}

export async function devicePoll(deviceCode: string): Promise<DevicePollResult> {
  const pollParams = new URLSearchParams({
    client_id: ghClientId(),
    device_code: deviceCode,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
  });
  const { data } = await ghFetchJson(GH_ACCESS_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: pollParams.toString(),
  });

  if (data?.error) {
    switch (data.error) {
      case 'authorization_pending':
        return { pending: true, slowDown: false };
      case 'slow_down':
        return { pending: true, slowDown: true };
      case 'expired_token':
        throw new ApiError(410, 'El código expiró. Vuelve a iniciar la conexión con GitHub.');
      case 'access_denied':
        throw new ApiError(403, 'Autorización cancelada en GitHub.');
      default:
        throw new ApiError(502, `GitHub devolvió un error: ${data.error_description || data.error}`);
    }
  }

  if (!data?.access_token) {
    throw new ApiError(502, 'GitHub no devolvió un access_token.');
  }

  return { pending: false, accessToken: data.access_token, tokenType: data.token_type, scope: data.scope };
}

// ---------------------------------------------------------------------------
// Validación y listado de modelos
// ---------------------------------------------------------------------------
export async function validateGithubToken(token: string): Promise<void> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), ghTimeoutMs());
  try {
    const response = await http.fetch('https://api.github.com/user', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'test-plan-app',
      },
      signal: controller.signal as any,
    });
    if (response.status === 401) throw new ApiError(401, 'Token de GitHub inválido o expirado.');
    if (!response.ok) throw new ApiError(502, 'No se pudo validar el token con GitHub.');
  } catch (error: unknown) {
    if (error instanceof ApiError) throw error;
    if (String((error as Error)?.message || '').includes('aborted')) {
      throw new ApiError(504, 'La validación con GitHub excedió el tiempo de espera.');
    }
    throw new ApiError(502, 'Error de conexión con GitHub.');
  } finally {
    clearTimeout(timeoutId);
  }
}
