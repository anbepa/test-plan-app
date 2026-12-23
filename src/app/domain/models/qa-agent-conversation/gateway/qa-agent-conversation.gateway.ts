import type {
  QaActionOutcome,
  QaApprovalDecision,
  QaConversation,
  QaConversationSummary,
  QaPendingAction,
} from '@core/ai/qa-agent/qa-agent.models';

/** Turnos guardados por conversación como máximo. */
export const QA_MAX_STORED_TURNS = 60;

/**
 * Conversaciones del Agente de QA y su auditoría de acciones. Hoy Supabase
 * (`qa_agent_conversations`, `qa_agent_actions`); en la migración, el BFF.
 */
export abstract class QaAgentConversationGateway {
  /** Conversaciones del usuario, la más reciente primero. */
  abstract list(limit?: number): Promise<QaConversationSummary[]>;
  abstract get(id: string): Promise<QaConversation | null>;
  abstract create(title: string): Promise<QaConversation>;
  abstract save(conversation: QaConversation): Promise<void>;
  abstract remove(id: string): Promise<void>;

  /** Acciones que esperan aprobación (una fila por acción). */
  abstract recordPending(conversationId: string, actions: readonly QaPendingAction[]): Promise<void>;
  /** Decisión del usuario sobre cada acción. */
  abstract recordDecisions(conversationId: string, decisions: readonly QaApprovalDecision[]): Promise<void>;
  /** Resultado de una acción (ejecutada, fallida, bloqueada). */
  abstract recordOutcome(conversationId: string, outcome: QaActionOutcome): Promise<void>;
  /** Marca como vencidas las acciones sin decisión de una conversación. */
  abstract expirePending(conversationId: string): Promise<void>;
}

/** uuid (formato v4) determinista a partir de un texto (FNV-1a en 4 vueltas). */
export function uuidFrom(text: string): string {
  let hex = '';
  for (let round = 0; round < 4; round++) {
    let h = (0x811c9dc5 ^ (round * 0x9e3779b1)) >>> 0;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
    hex += h.toString(16).padStart(8, '0');
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Id de la fila de auditoría: uuid derivado de la conversación y del `tool_call_id` del modelo.
 * Es estable, así el registro pendiente, la decisión y el resultado caen en la misma fila.
 */
export function actionUuid(conversationId: string, callId: string): string {
  return uuidFrom(`${conversationId}:${callId}`);
}

export function cleanTitle(title: string): string {
  const value = (title || '').replace(/\s+/g, ' ').trim();
  return (value.length > 80 ? `${value.slice(0, 79)}…` : value) || 'Conversación';
}
