import { AIMessage } from '@langchain/core/messages';
import { rawCalls } from '../agent-kit/create-agent-graph';
import { PROVIDER_TOOL_CALLS } from '../gateway-chat-model';
import type { ToolCall } from '../code-agent-runner';
import type { QaAutomationDraft, QaAutomationFile } from './qa-agent.models';

/**
 * Borrador de la automatización: los archivos que el agente validó por última vez quedan en el
 * contexto de la conversación. Así, en el turno siguiente (o tras una corrección del usuario) no se
 * reescriben de memoria: se recuperan con get_automation_draft y se corrige solo lo que cambia
 * (`from_draft: true` + los archivos cambiados, `remove_paths` para quitar).
 */
export const DRAFT_TOOLS = new Set(['validate_automation', 'commit_automation']);
const MAX_DRAFT_CHARS = 250_000;

function filesOf(value: unknown): QaAutomationFile[] {
  return (Array.isArray(value) ? value : [])
    .filter((f): f is { path: unknown; content: unknown } => !!f && typeof f === 'object')
    .map((f) => ({ path: String(f.path ?? '').trim(), content: String(f.content ?? '') }))
    .filter((f) => f.path);
}

const tail = (path: string) => path.replace(/^.*?(src\/)/, '$1');

/** Archivos finales de una llamada: los enviados, o el borrador combinado con los enviados. */
export function resolveDraftArgs(
  args: Record<string, unknown>,
  draft: QaAutomationDraft | undefined,
): Record<string, unknown> {
  const sent = filesOf(args['files']);
  const remove = (Array.isArray(args['remove_paths']) ? args['remove_paths'] : []).map((p) => tail(String(p)));
  const useDraft = !!draft?.files.length && (args['from_draft'] === true || !sent.length);
  const { from_draft: _fromDraft, remove_paths: _remove, ...rest } = args;
  if (!useDraft) return sent.length ? { ...rest, files: sent } : rest;
  const merged = new Map(draft!.files.map((f) => [tail(f.path), f]));
  for (const p of remove) merged.delete(p);
  for (const f of sent) merged.set(tail(f.path), f);
  return {
    ...rest,
    hu_id: rest['hu_id'] ?? draft!.huId,
    files: [...merged.values()],
  };
}

/** Reescribe en la respuesta del modelo las llamadas que usan el borrador (antes de aprobar o ejecutar). */
export function withDraftCalls(reply: AIMessage, draft: QaAutomationDraft | undefined): AIMessage {
  const calls = rawCalls(reply);
  if (!calls.some((c) => DRAFT_TOOLS.has(c.function.name))) return reply;
  const rewritten: ToolCall[] = calls.map((call) => {
    if (!DRAFT_TOOLS.has(call.function.name)) return call;
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(call.function.arguments || '{}') as Record<string, unknown>;
    } catch {
      return call;
    }
    return { ...call, function: { ...call.function, arguments: JSON.stringify(resolveDraftArgs(args, draft)) } };
  });
  return new AIMessage({
    content: reply.content,
    additional_kwargs: { ...reply.additional_kwargs, [PROVIDER_TOOL_CALLS]: rewritten },
    tool_calls: reply.tool_calls ?? [],
    invalid_tool_calls: reply.invalid_tool_calls ?? [],
    response_metadata: reply.response_metadata,
    usage_metadata: reply.usage_metadata,
  });
}

/** Borrador nuevo tras validar: archivos, HU y resultado (errores en texto corto). */
export function draftAfterValidation(args: Record<string, unknown>, result: string): QaAutomationDraft | undefined {
  const files = filesOf(args['files']);
  if (!files.length || files.reduce((n, f) => n + f.content.length, 0) > MAX_DRAFT_CHARS) return undefined;
  const ok = /pasa la validación previa/.test(result) && !/NO pasa/.test(result);
  const errors = result
    .split('\n')
    .filter((l) => l.startsWith('- '))
    .slice(0, 15)
    .map((l) => l.slice(2, 300));
  return {
    huId: Number(args['hu_id']) || undefined,
    files,
    validation: { ok, errors: ok ? [] : errors },
    updatedAt: new Date().toISOString(),
  };
}

/** Lo que devuelve get_automation_draft. */
export function describeDraft(draft: QaAutomationDraft | undefined, path?: string): string {
  if (!draft?.files.length) return 'No hay borrador de automatización en esta conversación.';
  const files = path ? draft.files.filter((f) => tail(f.path) === tail(path)) : draft.files;
  if (!files.length)
    return `El borrador no tiene ${path}. Archivos: ${draft.files.map((f) => tail(f.path)).join(', ')}`;
  const head = `Borrador de automatización${draft.huId ? ` de la HU ${draft.huId}` : ''} (${draft.files.length} archivos) · última validación: ${
    draft.validation?.ok
      ? 'PASA'
      : `NO pasa${draft.validation?.errors.length ? `\n- ${draft.validation.errors.join('\n- ')}` : ''}`
  }`;
  return [head, ...files.map((f) => `\n=== ${f.path}\n${f.content}`)].join('\n');
}

/** Aviso al empezar un turno con borrador guardado. */
export function draftContext(draft: QaAutomationDraft | undefined): string {
  if (!draft?.files.length) return '';
  return `Hay un borrador de automatización guardado${draft.huId ? ` (HU ${draft.huId})` : ''}: ${draft.files
    .map((f) => tail(f.path))
    .join(
      ', ',
    )}. Última validación: ${draft.validation?.ok ? 'pasa' : 'NO pasa'}. Recupéralo con get_automation_draft (no lo reescribas de memoria); para corregir, llama validate_automation con from_draft: true y SOLO los archivos que cambian (remove_paths para quitar). commit_automation sin files sube el borrador.`;
}
