/**
 * Dirección https del mismo origen que `supabaseUrl` (el Supabase de la app) y sin usuario ni clave;
 * `null` si es de otro lugar. Así el servidor no descarga direcciones que elija el cliente.
 */
export function allowedUrl(value: unknown, supabaseUrl: string | undefined): string | null {
  if (typeof value !== 'string' || !supabaseUrl) return null;
  try {
    const url = new URL(value);
    const clean = !url.username && !url.password;
    return clean && url.protocol === 'https:' && url.origin === new URL(supabaseUrl).origin ? url.href : null;
  } catch {
    return null;
  }
}
