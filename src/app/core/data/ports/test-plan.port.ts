import type {
  DbRiskStrategy,
  DbTestPlan,
  DbTestPlanWithRelations,
  DbUserStoryWithRelations,
} from '@shared/models/database.model';

export interface RecentTestPlan {
  id: string;
  hu_title: string;
  updated_at: string;
}

export interface Page<T> {
  data: T[];
  count: number;
}

export interface PickerPage<T> extends Page<T> {
  matchedHuIds: string[];
}

export interface PlanStatistics {
  testPlans: number;
  userStories: number;
  testCases: number;
}

/* eslint-disable @typescript-eslint/no-explicit-any -- filas de vistas/consultas que hoy se usan sin tipo */

/**
 * Contrato de acceso a planes de prueba. Implementación actual: Supabase
 * (`core/data/supabase`). En la migración: llamadas al BFF.
 * Todos los métodos lanzan `DataError` si la operación falla.
 */
export abstract class TestPlanPort {
  /** `true` si el almacenamiento está configurado (sin red). */
  abstract isReady(): boolean;
  /** Últimos planes modificados por el usuario. */
  abstract recentByUser(userId: string, limit: number): Promise<RecentTestPlan[]>;
  /** Nombre de la célula del plan, o `null`. */
  abstract getCellName(testPlanId: string): Promise<string | null>;
  abstract setCellName(testPlanId: string, cellName: string): Promise<void>;

  /** Guarda plan + HUs + casos + pasos en una transacción. Devuelve el id del plan. */
  abstract saveComplete(testPlan: DbTestPlan, userStories: DbUserStoryWithRelations[]): Promise<string>;
  abstract listWithRelations(userId: string, page: number, pageSize: number): Promise<Page<any>>;
  /** Selector de planes: busca por título del plan, ID o título de la HU. */
  abstract searchForPicker(userId: string, search: string, page: number, pageSize: number): Promise<PickerPage<any>>;
  abstract listSummaries(userId: string, page: number, pageSize: number): Promise<Page<any>>;
  abstract listHeaders(userId: string): Promise<any[]>;
  abstract getHeaderById(id: string, userId: string): Promise<any>;
  /** Plan con HUs, casos y pasos (sin ordenar). */
  abstract getById(id: string, userId: string): Promise<DbTestPlanWithRelations>;
  /** Actualiza el plan; con `userId` solo si es del usuario. */
  abstract update(id: string, updates: Partial<DbTestPlan>, userId?: string): Promise<void>;
  abstract delete(id: string, userId: string): Promise<void>;
  abstract getRiskStrategy(testPlanId: string): Promise<DbRiskStrategy | null>;
  abstract upsertRiskStrategy(testPlanId: string, riskData: unknown): Promise<void>;
  abstract statistics(userId: string): Promise<PlanStatistics>;
}
