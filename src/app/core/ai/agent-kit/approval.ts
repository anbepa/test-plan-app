import type { ToolKind } from './tool-definition';

/**
 * Aprobaciones por chat controladas en el código: una herramienta `write` o `danger` solo se
 * ejecuta con una decisión aprobada para ese `tool_call_id` y esos argumentos exactos (hash).
 * El texto del prompt no basta: aunque el modelo se salte el paso, aquí no pasa nada sin aprobación.
 */

export interface PendingAction {
  /** `tool_call_id` del modelo. */
  id: string;
  tool: string;
  kind: ToolKind;
  args: unknown;
  argsHash: string;
  title: string;
}

export interface ApprovalDecision {
  id: string;
  approved: boolean;
  /** Hash de los argumentos que vio el usuario (los editados, si los cambió). */
  argsHash: string;
  /** Argumentos corregidos en la tarjeta ("Editar"). */
  editedArgs?: unknown;
  /** Segunda confirmación de las acciones peligrosas. */
  confirmed?: boolean;
}

export type ApprovalCheck = { ok: true; args: unknown } | { ok: false; reason: string };

export function requiresApproval(kind: ToolKind): boolean {
  return kind !== 'read';
}

/** JSON con las llaves ordenadas: el mismo objeto da siempre el mismo texto. */
export function stableStringify(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

/** Hash FNV-1a de 64 bits (dos mitades de 32) de los argumentos normalizados. Síncrono y sin dependencias. */
export function hashArgs(args: unknown): string {
  const text = stableStringify(args);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c ^ (h1 >>> 7), 0x5bd1e995) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

export function pendingAction(action: Omit<PendingAction, 'argsHash'>): PendingAction {
  return { ...action, argsHash: hashArgs(action.args) };
}

/** Decide si una acción se puede ejecutar y con qué argumentos. */
export function checkApproval(action: PendingAction, decision: ApprovalDecision | undefined): ApprovalCheck {
  if (!requiresApproval(action.kind)) return { ok: true, args: action.args };
  if (!decision || decision.id !== action.id)
    return { ok: false, reason: 'No se ejecutó: falta la aprobación del usuario.' };
  if (!decision.approved) return { ok: false, reason: 'Rechazada por el usuario. No se ejecutó.' };
  const args = decision.editedArgs !== undefined ? decision.editedArgs : action.args;
  if (hashArgs(args) !== decision.argsHash) {
    return { ok: false, reason: 'No se ejecutó: los argumentos no coinciden con los que aprobó el usuario.' };
  }
  if (action.kind === 'danger' && !decision.confirmed) {
    return { ok: false, reason: 'No se ejecutó: la acción es peligrosa y falta la segunda confirmación.' };
  }
  return { ok: true, args };
}

/** Límite de acciones de escritura por conversación en una ventana de tiempo (evita ciclos que escriban en masa). */
export class WriteRateLimiter {
  private readonly stamps = new Map<string, number[]>();

  constructor(
    private readonly maxPerWindow = 10,
    private readonly windowMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Registra una escritura; devuelve false si se pasó del límite (y no la registra). */
  tryAcquire(conversationId: string): boolean {
    const t = this.now();
    const recent = (this.stamps.get(conversationId) || []).filter((stamp) => t - stamp < this.windowMs);
    if (recent.length >= this.maxPerWindow) {
      this.stamps.set(conversationId, recent);
      return false;
    }
    recent.push(t);
    this.stamps.set(conversationId, recent);
    return true;
  }
}
