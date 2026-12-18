import { Injectable, inject } from '@angular/core';
import { SupabaseClientService } from '../supabase-client.service';
import { SessionService } from '@core/auth/session.service';
import {
  emptyContext,
  type QaAgentTurn,
  type QaConversation,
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
}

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

  private userId(): Promise<string> {
    return this.session.requireVerifiedUserId('Sesión inválida. Inicia sesión nuevamente.');
  }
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
    },
  };
}
