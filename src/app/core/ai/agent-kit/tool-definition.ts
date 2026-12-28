import { z } from 'zod';

/**
 * Definición de herramientas de un agente: nombre, tipo (lectura, escritura o peligrosa), esquema
 * zod de los argumentos (de él sale el JSON Schema que ve el modelo) y la función que la ejecuta.
 * TypeScript puro: sin Angular, se prueba sin TestBed.
 */

/** `read` se ejecuta sin preguntar; `write` pide aprobación; `danger` pide aprobación y segunda confirmación. */
export type ToolKind = 'read' | 'write' | 'danger';

/** Resultado de una herramienta: nunca se lanzan excepciones hacia el modelo. */
export type ToolResult<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

export interface ToolDefinition<S extends z.ZodType = z.ZodType, C = unknown> {
  /** Nombre en inglés, snake_case. */
  name: string;
  /** Descripción en español para el modelo. */
  description: string;
  kind: ToolKind;
  /** Con estos argumentos la escritura es peligrosa (p. ej. borra algo) y pide la segunda confirmación. */
  isDanger?: (args: z.infer<S>) => boolean;
  /** Dominio al que pertenece (azure, pipelines, plan…); `common` está siempre disponible. */
  domain: string;
  schema: S;
  /** Trabaja varios minutos por su cuenta: ese tiempo no se descuenta del que tiene el agente para responder. */
  longRunning?: boolean;
  /** Título en lenguaje claro para la tarjeta de aprobación. */
  title?: (args: z.infer<S>) => string;
  /** Etiquetas en español de los argumentos (tarjeta de aprobación). */
  argLabels?: Record<string, string>;
  /** Argumentos internos que no se muestran en la tarjeta (ids de borradores, JSON que ya resume la vista previa). */
  hiddenArgs?: readonly string[];
  /**
   * Vista previa para la tarjeta de aprobación (p. ej. los escenarios que se van a guardar). Se
   * agrega a los argumentos; si falla, la tarjeta muestra solo los argumentos.
   */
  preview?: (args: z.infer<S>, ctx: C) => Promise<{ label: string; value: string }[]>;
  run: (args: z.infer<S>, ctx: C) => Promise<ToolResult>;
}

/** Formato de herramienta que espera el modelo (OpenAI / DeepSeek / GitHub Models). */
export interface ModelTool {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export const COMMON_DOMAIN = 'common';

/** Ayuda a inferir los tipos de `run` a partir del esquema. */
export function defineTool<S extends z.ZodType, C = unknown>(def: ToolDefinition<S, C>): ToolDefinition<S, C> {
  return def;
}

/** JSON Schema de los argumentos, generado desde el esquema zod (una sola fuente de verdad). */
export function toModelTool(def: ToolDefinition): ModelTool {
  const { $schema: _ignored, ...parameters } = z.toJSONSchema(def.schema, { io: 'input' }) as Record<string, unknown>;
  return { type: 'function', function: { name: def.name, description: def.description, parameters } };
}

/** Algunos modelos mandan una lista o un objeto como texto JSON ('["name"]'): se convierte en vez de rechazarlo. */
function unwrapJsonText(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const unwrap = (value: unknown): unknown => {
    if (typeof value !== 'string' || !/^\s*[[{]/.test(value)) return value;
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  };
  return Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, unwrap(value)]));
}

/** Valida los argumentos del modelo con zod. */
export function parseToolArgs<S extends z.ZodType>(
  def: Pick<ToolDefinition<S>, 'name' | 'schema'>,
  raw: unknown,
): { ok: true; args: z.infer<S> } | { ok: false; error: string } {
  const parsed = def.schema.safeParse(raw);
  if (parsed.success) return { ok: true, args: parsed.data };
  const unwrapped = def.schema.safeParse(unwrapJsonText(raw));
  if (unwrapped.success) return { ok: true, args: unwrapped.data };
  const issues = parsed.error.issues.map((issue) => `${issue.path.join('.') || '(raíz)'}: ${issue.message}`);
  return { ok: false, error: `Argumentos inválidos para ${def.name}: ${issues.join('; ')}` };
}

/** Valida y ejecuta: cualquier error se devuelve como `{ ok: false }`. */
export async function executeTool<C>(def: ToolDefinition<z.ZodType, C>, raw: unknown, ctx: C): Promise<ToolResult> {
  const parsed = parseToolArgs(def, raw);
  if (!parsed.ok) return parsed;
  try {
    return await def.run(parsed.args, ctx);
  } catch (error: unknown) {
    return { ok: false, error: toolErrorText(error) };
  }
}

export function toolErrorText(error: unknown): string {
  if (error instanceof Error) return error.message || 'error';
  const e = error as { error?: { message?: string }; message?: string } | null;
  return e?.error?.message || e?.message || (typeof error === 'string' ? error : 'error');
}

/** Registro de herramientas agrupadas por dominio. */
export class ToolRegistry<C = unknown> {
  private readonly tools = new Map<string, ToolDefinition<z.ZodType, C>>();

  register(...defs: ToolDefinition<z.ZodType, C>[]): this {
    for (const def of defs) {
      if (this.tools.has(def.name)) throw new Error(`Herramienta duplicada: ${def.name}`);
      this.tools.set(def.name, def);
    }
    return this;
  }

  get(name: string): ToolDefinition<z.ZodType, C> | undefined {
    return this.tools.get(name);
  }

  domains(): string[] {
    return Array.from(new Set(Array.from(this.tools.values(), (def) => def.domain))).filter(
      (domain) => domain !== COMMON_DOMAIN,
    );
  }

  /** Herramientas comunes más las de los dominios pedidos (en orden de registro). */
  forDomains(domains: readonly string[]): ToolDefinition<z.ZodType, C>[] {
    const wanted = new Set([COMMON_DOMAIN, ...domains]);
    return Array.from(this.tools.values()).filter((def) => wanted.has(def.domain));
  }

  modelTools(domains: readonly string[]): ModelTool[] {
    return this.forDomains(domains).map((def) => toModelTool(def as ToolDefinition));
  }
}
