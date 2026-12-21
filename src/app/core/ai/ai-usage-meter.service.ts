import { Injectable } from '@angular/core';
import type { LlmUsage } from './code-agent-runner';

/** Una llamada al modelo: lo mínimo para saber dónde se gastan los tokens. */
export interface AiCallUsage {
  /** Etiqueta corta de la llamada (p. ej. "generate-cases", "risk", "code-agent"). */
  label: string;
  model?: string;
  promptTokens: number;
  completionTokens: number;
  /** Tokens de entrada servidos desde caché del proveedor (si lo informa). */
  cachedTokens: number;
  /** true cuando el proveedor no informó uso y se estimó (~4 caracteres por token). */
  estimated: boolean;
}

export interface AiUsageTotals {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  estimatedCalls: number;
}

/** Estimación gruesa para respuestas en stream sin bloque `usage`. */
export function estimateTokens(text: string): number {
  return Math.ceil((text || '').length / 4);
}

/**
 * Medidor ligero de tokens: abre una medición
 * con `begin()` al empezar el paso y la cierra con `end()`. Las llamadas a Copilot
 * (servicios de IA) se registran con `record()`; fuera de una medición no hacen nada.
 */
@Injectable({ providedIn: 'root' })
export class AiUsageMeter {
  private current: AiCallUsage[] | null = null;

  begin(): void {
    this.current = [];
  }

  record(call: AiCallUsage): void {
    this.current?.push(call);
  }

  /** Registra a partir del bloque `usage` de una respuesta (formato OpenAI/Copilot). */
  recordResponse(
    label: string,
    model: string | undefined,
    usage: LlmUsage | null | undefined,
    fallback: { promptText: string; completionText: string },
  ): void {
    if (!this.current) return;
    const hasUsage = usage && (usage.prompt_tokens != null || usage.completion_tokens != null);
    this.record({
      label,
      model,
      promptTokens: hasUsage ? Number(usage.prompt_tokens || 0) : estimateTokens(fallback.promptText),
      completionTokens: hasUsage ? Number(usage.completion_tokens || 0) : estimateTokens(fallback.completionText),
      cachedTokens: Number(usage?.prompt_tokens_details?.cached_tokens ?? usage?.prompt_cache_hit_tokens ?? 0),
      estimated: !hasUsage,
    });
  }

  /** Llamadas registradas hasta ahora en la medición abierta (sin cerrarla). */
  peek(): AiCallUsage[] {
    return this.current ? [...this.current] : [];
  }

  end(): { calls: AiCallUsage[]; totals: AiUsageTotals } {
    const calls = this.current || [];
    this.current = null;
    return { calls, totals: AiUsageMeter.totalsOf(calls) };
  }

  static totalsOf(calls: AiCallUsage[]): AiUsageTotals {
    return calls.reduce<AiUsageTotals>(
      (t, c) => ({
        calls: t.calls + 1,
        promptTokens: t.promptTokens + c.promptTokens,
        completionTokens: t.completionTokens + c.completionTokens,
        cachedTokens: t.cachedTokens + c.cachedTokens,
        estimatedCalls: t.estimatedCalls + (c.estimated ? 1 : 0),
      }),
      { calls: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, estimatedCalls: 0 },
    );
  }
}

/** Texto de una línea para el registro del paso. */
export function formatUsageLine(calls: AiCallUsage[]): string {
  const t = AiUsageMeter.totalsOf(calls);
  const cached = t.cachedTokens ? ` (${t.cachedTokens} en caché)` : '';
  const est = t.estimatedCalls ? ` · ${t.estimatedCalls} estimada(s)` : '';
  const detail =
    calls.length > 1
      ? ' [' + calls.map((c) => `${c.label} ${c.promptTokens}/${c.completionTokens}`).join(', ') + ']'
      : '';
  const models = Array.from(new Set(calls.map((c) => c.model).filter(Boolean)));
  const modelText = models.length ? ` · modelo ${models.join(', ')}` : '';
  return `Tokens: ${t.calls} llamada(s) · entrada ${t.promptTokens}${cached} · salida ${t.completionTokens}${est}${modelText}${detail}`;
}
