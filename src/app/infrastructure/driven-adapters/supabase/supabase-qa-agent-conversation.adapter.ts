import { Injectable, inject } from '@angular/core';
import { SupabaseClientService } from '@infrastructure/driven-adapters/supabase/supabase-client.service';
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
import { throwIfDataError } from '@domain/models/common/data-error';
import {
  QA_MAX_STORED_TURNS,
  actionUuid,
  cleanTitle,
  type QaAgentConversationGateway,
} from '@domain/models/qa-agent-conversation/gateway/qa-agent-conversation.gateway';

interface ConversationRow {
  id: string;
  title: string | null;
  messages?: unknown;
  context?: unknown;
  updated_at: string;
}

const ACTIONS = 'qa_agent_actions';
const TABLE = 'qa_agent_conversations';

/** Conversaciones del Agente de QA en Supabase. Consultas movidas tal cual desde `QaAgentRepository`. */
@Injectable({ providedIn: 'root' })
export class SupabaseQaAgentConversationAdapter implements QaAgentConversationGateway {
  private readonly supabaseClient = inject(SupabaseClientService);
  private readonly session = inject(SessionService);

  private get db() {
    return this.supabaseClient.supabase;
  }

  async list(limit = 50): Promise<QaConversationSummary[]> {
    const userId = await this.session.requireUserId('Sesión inválida. Inicia sesión nuevamente.');
    const { data, error } = await this.db
      .from(TABLE)
      .select('id, title, updated_at')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false })
      .limit(limit);
    throwIfDataError(error);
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
    throwIfDataError(error);
    return data ? toConversation(data as ConversationRow) : null;
  }

  async create(title: string): Promise<QaConversation> {
    const userId = await this.userId();
    const { data, error } = await this.db
      .from(TABLE)
      .insert({ user_id: userId, title: cleanTitle(title), messages: [], context: emptyContext() })
      .select('id, title, messages, context, updated_at')
      .single();
    throwIfDataError(error);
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
    throwIfDataError(error);
  }

  async remove(id: string): Promise<void> {
    const { error } = await this.db.from(TABLE).delete().eq('id', id);
    throwIfDataError(error);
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
    throwIfDataError(error);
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
      throwIfDataError(error);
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
    throwIfDataError(error);
  }

  async expirePending(conversationId: string): Promise<void> {
    const { error } = await this.db
      .from(ACTIONS)
      .update({ status: 'expired', decided_at: new Date().toISOString() })
      .eq('conversation_id', conversationId)
      .eq('status', 'pending');
    throwIfDataError(error);
  }

  private userId(): Promise<string> {
    return this.session.requireVerifiedUserId('Sesión inválida. Inicia sesión nuevamente.');
  }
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
      ...(Array.isArray(context.refs) ? { refs: context.refs.map(String).slice(-10) } : {}),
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
