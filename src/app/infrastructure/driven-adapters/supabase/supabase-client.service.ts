import { Injectable } from '@angular/core';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { environment } from '@env/environment';
import { logError } from '@shared/utils/log-error';
import { sessionLock } from './session-lock';

const AUTH_TIMEOUT_MS = 12000;

/** Las llamadas de sesión se cortan si el servidor no contesta: sin límite, la app no terminaba de cargar. */
const fetchWithAuthTimeout: typeof fetch = (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (!url.includes('/auth/v1/') || init?.signal) return fetch(input, init);
  return fetch(input, { ...init, signal: AbortSignal.timeout(AUTH_TIMEOUT_MS) });
};

@Injectable({
  providedIn: 'root',
})
export class SupabaseClientService {
  public supabase: SupabaseClient;

  constructor() {
    // Validar que las variables de entorno están configuradas
    if (!environment.supabaseUrl || environment.supabaseUrl === '${SUPABASE_URL}') {
      logError('SUPABASE_URL no está configurada correctamente');
      throw new Error('Variables de entorno de Supabase no configuradas. Verifica la configuración en Vercel.');
    }

    if (!environment.supabaseKey || environment.supabaseKey === '${SUPABASE_KEY}') {
      logError('SUPABASE_KEY no está configurada correctamente');
      throw new Error('Variables de entorno de Supabase no configuradas. Verifica la configuración en Vercel.');
    }

    // Inicializar cliente de Supabase con environment.ts
    this.supabase = createClient(environment.supabaseUrl, environment.supabaseKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        lock: sessionLock,
      },
      global: { fetch: fetchWithAuthTimeout },
    });
  }

  /**
   * Verificar si la base de datos está lista
   */
  isReady(): boolean {
    return !!(environment.supabaseUrl && environment.supabaseKey);
  }
}
