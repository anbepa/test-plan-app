import { DetailedTestCase as OriginalDetailedTestCase, HUData as OriginalHUData } from '@shared/models/hu-data.model';
import { CriterionCodeStatus } from '@shared/models/code-agent.model';
export interface CoverageRow {
  id: string;
  criterion: string;
  status: CriterionCodeStatus;
  /** Detalle partido en texto y `código` para mostrarlo sin las comillas invertidas. */
  detailParts: { text: string; code: boolean }[];
  detail: string;
}

export interface UIDetailedTestCase extends OriginalDetailedTestCase {
  isExpanded?: boolean;
}

export interface UIHUData extends OriginalHUData {
  detailedTestCases: UIDetailedTestCase[];
}

export type ComponentState = 'initialForm' | 'previewingGenerated' | 'editingForRefinement' | 'submitting';

/** Pasos del flujo de generación, en el orden en que se alimentan entre sí. */
export type FlowStepId = 'hu' | 'criteria' | 'code' | 'context' | 'generate';

export type FlowStepStatus = 'pending' | 'running' | 'done' | 'stale' | 'optional';

export interface FlowStep {
  id: FlowStepId;
  num: number;
  title: string;
  status: FlowStepStatus;
  statusLabel: string;
  summary: string;
}

export const FLOW_STATUS_LABELS: Record<FlowStepStatus, string> = {
  pending: 'Pendiente',
  running: 'En curso',
  done: 'Listo',
  stale: 'Desactualizado',
  optional: 'Opcional',
};

/** Pasos que se resumen en una línea al completarse (el contexto técnico se revisa antes de generar). */
export const COLLAPSIBLE_STEPS: FlowStepId[] = ['hu', 'criteria', 'code'];
