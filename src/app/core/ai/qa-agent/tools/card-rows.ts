import { toolErrorText } from '../../agent-kit/tool-definition';
import type { QaToolContext, QaWorkItemDetail } from '../qa-agent.models';

/**
 * Filas de la tarjeta de aprobación que dicen SOBRE QUÉ se va a actuar: quien aprueba reconoce el
 * nombre de un plan o de un work item, no su id.
 */
export interface CardRow {
  label: string;
  value: string;
}

/** El plan de la app por su nombre. Si el id no existe, falla: la acción no se le muestra al usuario. */
export async function planRow(ctx: QaToolContext, planId: string): Promise<CardRow> {
  const plan = await ctx.plans.getPlan(planId);
  if (!plan) throw new Error(`No existe el plan ${planId} en la app: búscalo con search_plans`);
  return { label: 'Plan', value: plan.title };
}

/** Lee el work item para la tarjeta. Si Azure no contesta, se avisa en la tarjeta en vez de impedir la acción. */
export async function workItemRow(
  ctx: QaToolContext,
  id: number,
): Promise<{ row: CardRow; item: QaWorkItemDetail | null }> {
  try {
    const item = await ctx.azure.getWorkItem(id);
    return { item, row: { label: 'En Azure', value: `${item.type} ${item.id} «${item.title}» · ${item.state}` } };
  } catch (error: unknown) {
    const reason = toolErrorText(error);
    if (/no existe/i.test(reason)) throw new Error(`El work item ${id} no existe en Azure DevOps o no tienes acceso`);
    return { item: null, row: { label: 'En Azure', value: `No se pudo leer el work item ahora (${reason})` } };
  }
}
