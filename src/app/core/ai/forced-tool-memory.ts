const STORAGE_KEY = 'ai-forced-tool-unsupported';
/** Se olvida a los días: el usuario pudo cambiar de modelo o el proveedor pudo empezar a aceptarlo. */
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Proveedores cuyo modelo no acepta `tool_choice` forzado. Se recuerda en el navegador para no perder
 * una petición rechazada en cada visita; en modo automático el agente funciona igual.
 */
export class ForcedToolMemory {
  private readonly since = readSaved();

  has(providerId: string | null): boolean {
    const at = this.since.get(keyOf(providerId));
    return at !== undefined && Date.now() - at < TTL_MS;
  }

  add(providerId: string | null): void {
    this.since.set(keyOf(providerId), Date.now());
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(this.since)));
    } catch {
      /* sin almacenamiento local (modo privado): solo dura esta sesión */
    }
  }
}

function keyOf(providerId: string | null): string {
  return providerId || 'deepseek';
}

function readSaved(): Map<string, number> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return new Map(Object.entries(saved ?? {}).filter((entry): entry is [string, number] => Number(entry[1]) > 0));
  } catch {
    return new Map();
  }
}
