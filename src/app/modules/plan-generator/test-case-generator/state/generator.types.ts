/** Pasos del flujo de generación, en el orden en que se alimentan entre sí. */
export type FlowStepId = 'hu' | 'criteria' | 'code' | 'context';

export type FlowStepStatus = 'pending' | 'running' | 'done' | 'stale';

export interface FlowStep {
  id: FlowStepId;
  num: number;
  title: string;
  status: FlowStepStatus;
  statusLabel: string;
  /** Lo que contiene el paso, en una línea. */
  summary: string;
}

/** Lo que se ve en la pantalla: el formulario, los casos generados, su edición o el envío al plan. */
export type GeneratorView = 'form' | 'preview' | 'editing' | 'submitting';

/** La técnica de prueba la elige la IA. */
export const AUTO_TECHNIQUE = 'Automática';

/** Errores que se arreglan actualizando el PAT de Azure DevOps en Configuración. */
export function isPatError(message: string | null): boolean {
  return !!message && /\bPAT\b/.test(message);
}
