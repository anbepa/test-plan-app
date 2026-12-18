import { Injectable, inject } from '@angular/core';
import { SupabaseClientService } from '../supabase-client.service';
import { SessionService } from '@core/auth/session.service';
import {
  emptyContext,
  type QaActionOutcome,
  type QaApprovalDecision,
  type QaPendingAction,
  type QaAgentTurn,
  type QaConversation,
  type QaAutomationDraft,
  type QaConversationContext,
  type QaConversationSummary,
} from '@core/ai/qa-agent/qa-agent.models';

/** Turnos guardados por conversación como máximo. */
export const QA_MAX_STORED_TURNS = 60;

interface ConversationRow {
  id: string;
  title: string | null;
  messages?: unknown;
  context?: unknown;
  updated_at: string;
}

/**
 * Conversaciones del Agente de QA (`qa_agent_conversations`). Contrato aquí; implementación
 * Supabase abajo (en la migración al BFF solo cambia la implementación).
 */
@Injectable({ providedIn: 'root', useFactory: () => inject(SupabaseQaAgentRepository) })
export abstract class QaAgentRepository {
  /** Conversaciones del usuario, la más reciente primero. */
  abstract list(limit?: number): Promise<QaConversationSummary[]>;
  abstract get(id: string): Promise<QaConversation | null>;
  abstract create(title: string): Promise<QaConversation>;
  abstract save(conversation: QaConversation): Promise<void>;
  abstract remove(id: string): Promise<void>;

  // ─── Auditoría de acciones (`qa_agent_actions`) ───────────────────────────
  /** Acciones que esperan aprobación (una fila por acción). */
  abstract recordPending(conversationId: string, actions: readonly QaPendingAction[]): Promise<void>;
  /** Decisión del usuario sobre cada acción. */
  abstract recordDecisions(conversationId: string, decisions: readonly QaApprovalDecision[]): Promise<void>;
  /** Resultado de una acción (ejecutada, fallida, bloqueada). */
  abstract recordOutcome(conversationId: string, outcome: QaActionOutcome): Promise<void>;
  /** Marca como vencidas las acciones sin decisión de una conversación. */
  abstract expirePending(conversationId: string): Promise<void>;
}

const ACTIONS = 'qa_agent_actions';

const TABLE = 'qa_agent_conversations';

@Injectable({ providedIn: 'root' })
export class SupabaseQaAgentRepository extends QaAgentRepository {
  private readonly supabaseClient = inject(SupabaseClientService);
  private readonly session = inject(SessionService);

  private get db() {
    return this.supabaseClient.supabase;
  }

  async list(limit = 50): Promise<QaConversationSummary[]> {
    const userId = await this.userId();
    const { data, error } = await this.db
      .from(TABLE)
      .select('id, title, updated_at')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false })
      .limit(limit);
    if (error) throw new Error(error.message);
    return ((data ?? []) as ConversationRow[]).map((row) => ({
      id: row.id,
      title: row.title || 'Conversación',
      updatedAt: row.updated_at,
    }));
  }

  async get(id: string): Promise<QaConversation | null> {
    const { data, error } = await this.db
      .from(TABLE)
      .select('id, title, messages, context, updated_at')
      .eq('id', id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? toConversation(data as ConversationRow) : null;
  }

  async create(title: string): Promise<QaConversation> {
    const userId = await this.userId();
    const { data, error } = await this.db
      .from(TABLE)
      .insert({ user_id: userId, title: cleanTitle(title), messages: [], context: emptyContext() })
      .select('id, title, messages, context, updated_at')
      .single();
    if (error) throw new Error(error.message);
    return toConversation(data as ConversationRow);
  }

  async save(conversation: QaConversation): Promise<void> {
    const { error } = await this.db
      .from(TABLE)
      .update({
        title: cleanTitle(conversation.title),
        messages: conversation.messages.slice(-QA_MAX_STORED_TURNS),
        context: conversation.context,
      })
      .eq('id', conversation.id);
    if (error) throw new Error(error.message);
  }

  async remove(id: string): Promise<void> {
    const { error } = await this.db.from(TABLE).delete().eq('id', id);
    if (error) throw new Error(error.message);
  }

  async recordPending(conversationId: string, actions: readonly QaPendingAction[]): Promise<void> {
    if (!actions.length) return;
    const userId = await this.userId();
    const rows = actions.map((a) => ({
      id: actionUuid(conversationId, a.id),
      user_id: userId,
      conversation_id: conversationId,
      tool: a.tool,
      kind: a.kind,
      args: a.args ?? {},
      args_hash: a.argsHash,
      status: 'pending',
    }));
    const { error } = await this.db.from(ACTIONS).upsert(rows);
    if (error) throw new Error(error.message);
  }

  async recordDecisions(conversationId: string, decisions: readonly QaApprovalDecision[]): Promise<void> {
    const now = new Date().toISOString();
    for (const d of decisions) {
      const changes: Record<string, unknown> = {
        status: d.approved ? 'approved' : 'rejected',
        decided_at: now,
        args_hash: d.argsHash,
        ...(d.editedArgs !== undefined ? { args: d.editedArgs } : {}),
      };
      const { error } = await this.db.from(ACTIONS).update(changes).eq('id', actionUuid(conversationId, d.id));
      if (error) throw new Error(error.message);
    }
  }

  async recordOutcome(conversationId: string, outcome: QaActionOutcome): Promise<void> {
    if (outcome.status === 'rejected') return; // ya quedó en recordDecisions
    const executed = outcome.status === 'executed';
    const { error } = await this.db
      .from(ACTIONS)
      .update({
        status: executed ? 'executed' : 'failed',
        executed_at: new Date().toISOString(),
        ...(executed ? { result: { message: outcome.message } } : { error: outcome.message }),
      })
      .eq('id', actionUuid(conversationId, outcome.id));
    if (error) throw new Error(error.message);
  }

  async expirePending(conversationId: string): Promise<void> {
    const { error } = await this.db
      .from(ACTIONS)
      .update({ status: 'expired', decided_at: new Date().toISOString() })
      .eq('conversation_id', conversationId)
      .eq('status', 'pending');
    if (error) throw new Error(error.message);
  }

  private userId(): Promise<string> {
    return this.session.requireVerifiedUserId('Sesión inválida. Inicia sesión nuevamente.');
  }
}

/**
 * Id de la fila de auditoría: uuid derivado de la conversación y del `tool_call_id` del modelo.
 * Es estable, así el registro pendiente, la decisión y el resultado caen en la misma fila.
 */
export function actionUuid(conversationId: string, callId: string): string {
  return uuidFrom(`${conversationId}:${callId}`);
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

export function cleanTitle(title: string): string {
  const value = (title || '').replace(/\s+/g, ' ').trim();
  return (value.length > 80 ? `${value.slice(0, 79)}…` : value) || 'Conversación';
}

export function toConversation(row: ConversationRow): QaConversation {
  const context = (row.context && typeof row.context === 'object' ? row.context : {}) as Partial<QaConversationContext>;
  return {
    id: row.id,
    title: row.title || 'Conversación',
    updatedAt: row.updated_at,
    messages: Array.isArray(row.messages) ? (row.messages as QaAgentTurn[]) : [],
    context: {
      facts: Array.isArray(context.facts) ? context.facts.map(String) : [],
      domains: Array.isArray(context.domains) ? context.domains.map(String) : [],
      ...(typeof context.workItemId === 'number' ? { workItemId: context.workItemId } : {}),
      ...(draftOf(context.automationDraft) ? { automationDraft: draftOf(context.automationDraft) } : {}),
    },
  };
}

/** Borrador de automatización guardado en el contexto (se descarta si no tiene la forma esperada). */
function draftOf(value: unknown): QaAutomationDraft | undefined {
  const d = value as Partial<QaAutomationDraft> | undefined;
  if (!d || !Array.isArray(d.files) || !d.files.length) return undefined;
  const files = d.files
    .filter((f) => f && typeof f.path === 'string' && typeof f.content === 'string')
    .map((f) => ({ path: f.path, content: f.content }));
  if (!files.length) return undefined;
  return {
    ...(typeof d.huId === 'number' ? { huId: d.huId } : {}),
    files,
    ...(d.validation && typeof d.validation.ok === 'boolean'
      ? { validation: { ok: d.validation.ok, errors: (d.validation.errors ?? []).map(String) } }
      : {}),
    updatedAt: String(d.updatedAt ?? ''),
  };
}
