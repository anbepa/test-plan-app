import { effortLabel } from '@domain/models/github-models.model';

/** Cómo se respondió un turno: llamadas al modelo, lecturas, tokens y tiempo. */
export interface AgentChatStats {
  llmCalls: number;
  toolCalls: number;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  /** DeepSeek razonó antes de responder. */
  deep?: boolean;
  /** Nivel de esfuerzo con el que respondió Copilot. */
  effort?: string;
  cachedTokens?: number;
  /** El modelo que eligió Copilot en «Automático». */
  autoModel?: string;
}

/** Un turno de la conversación tal como lo muestra el chat (común a todos los agentes). */
export interface AgentChatTurn {
  role: 'user' | 'assistant';
  content: string;
  plan?: string[];
  sources?: string[];
  stats?: AgentChatStats;
}

/** Estado de la respuesta en curso. */
export interface AgentChatRun {
  question: string;
  plan: string[];
  /** Etiqueta extra junto a "Plan" (por ejemplo, "revisando el código"). */
  planNote?: string;
  activity: string[];
  /** Avisos cortos debajo de la actividad (hechos aprendidos, propuestas). */
  notes: { text: string; highlight?: boolean }[];
  draftHtml: string;
}

/** Texto de la línea de estadísticas bajo una respuesta. */
export function agentStatsLabel(stats?: AgentChatStats): string {
  if (!stats) return '';
  const secs = Math.max(1, Math.round((stats.durationMs || 0) / 1000));
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const parts = [plural(stats.llmCalls, 'llamada')];
  if (stats.autoModel) parts.unshift(`Automático: ${stats.autoModel}`);
  else if (stats.effort) parts.unshift(`Esfuerzo ${effortLabel(stats.effort).toLowerCase()}`);
  else if (stats.deep) parts.unshift('Con razonamiento');
  if (stats.toolCalls) parts.push(plural(stats.toolCalls, 'consulta'));
  const tokens = (stats.promptTokens || 0) + (stats.completionTokens || 0);
  if (tokens) {
    const cached = stats.cachedTokens ? ` (${stats.cachedTokens.toLocaleString('es-CO')} en caché)` : '';
    parts.push(`${tokens.toLocaleString('es-CO')} tokens${cached}`);
  }
  parts.push(`${secs} s`);
  return parts.join(' · ');
}
