import type { BaseMessage } from '@langchain/core/messages';

/**
 * Ids que el agente ya usó en la conversación (plan, ejecución). Al modelo solo le llega el texto de
 * los turnos anteriores, donde esos ids no aparecen: sin esto los vuelve a buscar en cada pregunta de
 * seguimiento («¿y el 3?») o se los inventa.
 */

/** Referencias que se recuerdan: las últimas usadas. */
const MAX_REFS = 6;
const PLAN_ID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
const RUN_ID = /^tr-[\w-]{4,40}$/;

interface RefMessage {
  content?: unknown;
  tool_calls?: { id?: string; name?: string; args?: Record<string, unknown> }[];
  tool_call_id?: string;
}

/** Referencias de la conversación más las de este turno, las más recientes al final y sin repetir. */
export function usedRefs(previous: readonly string[], messages: readonly BaseMessage[]): string[] {
  const refs = new Map(previous.map((ref) => [refId(ref), ref]));
  const list = messages as unknown as readonly RefMessage[];
  const results = new Map(list.flatMap((m) => (m.tool_call_id ? [[m.tool_call_id, String(m.content ?? '')]] : [])));
  for (const call of list.flatMap((m) => m.tool_calls ?? [])) {
    const result = results.get(call.id ?? '');
    // Sin resultado o con error, el id no está comprobado.
    if (!result || /^(Error|No )/.test(result)) continue;
    for (const id of idsIn(call)) {
      const ref = `${RUN_ID.test(id) ? 'ejecución' : 'plan de la app'} ${id}${titleOf(id, results.values())}`;
      refs.delete(id);
      refs.set(id, ref);
    }
  }
  return [...refs.values()].slice(-MAX_REFS);
}

function idsIn(call: { name?: string; args?: Record<string, unknown> }): string[] {
  const args = call.args ?? {};
  return [args['plan_id'], args['app_plan_id'], args['run_id'], call.name === 'get_plan' ? args['id'] : undefined]
    .map((value) => String(value ?? ''))
    .filter((id) => PLAN_ID.test(id) || RUN_ID.test(id));
}

/** El id que va dentro de la referencia. */
function refId(ref: string): string {
  return ref.split(' «')[0].split(' ').at(-1) ?? ref;
}

/** Título que acompaña al id en las tablas y encabezados de las herramientas. */
function titleOf(id: string, results: Iterable<string>): string {
  for (const text of results) {
    const row = text.split('\n').find((line) => line.startsWith(`| ${id} | `));
    const title = row?.split(' | ')[1] ?? new RegExp(`${id} «([^»]{1,200})»`).exec(text)?.[1];
    if (title) return ` «${title.trim().slice(0, 120)}»`;
  }
  return '';
}
