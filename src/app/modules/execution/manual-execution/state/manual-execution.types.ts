import { HUData } from '@domain/models/hu-data.model';

export interface PlanNode {
  id: string;
  title: string;

  /** Nombre corto y distinguible (p. ej. "HU 7932235 · Sprint 256"). */
  label: string;
  createdAt: string;
  expanded: boolean;
  hus: HuNode[];
}

export interface HuNode {
  id: string;
  dbUuid: string;
  title: string;
  hu: HUData;
  testPlanId: string;
  testPlanTitle: string;
  testCasesCount: number;
}

export const LOAD_ERROR = 'No se pudieron cargar todas las ejecuciones. Revisa tu conexión e intenta de nuevo.';
