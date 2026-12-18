import { Injectable, inject } from '@angular/core';
import type { HUData } from '@shared/models/hu-data.model';
import { DatabaseService } from '@core/database/database.service';
import { TestPlanMapperService } from '@core/database/test-plan-mapper.service';
import { GeneralSectionsConfigService } from '@core/services/general-sections-config.service';

/** Contenido del plan tal como lo arma "Generar planes de prueba". */
export interface TestPlanDraft {
  title: string;
  cellName: string;
  repositoryLink: string;
  outOfScope: string;
  strategy: string;
  limitations: string;
  assumptions: string;
  team: string;
  userStories: HUData[];
}

/** Textos por defecto de las secciones del plan (los mismos de "Generar planes de prueba"). */
export const PLAN_SECTION_DEFAULTS = {
  outOfScope: 'No se probarán funcionalidades o secciones diferentes a los definidos en el alcance.',
  strategy:
    'Trabajar en coordinación con el equipo de desarrollo para identificar y/o corregir errores en etapas tempranas del proyecto.\nReportar bugs de manera inmediata, con el fin de que sean corregidos lo más pronto posible y no se vean afectadas las fechas planteadas para las entregas que generan valor al cliente.\nEl ambiente de certificación se encuentra estable.',
  limitations: 'No tener los permisos requeridos para la aplicación.',
  assumptions:
    'El equipo de desarrollo ha realizado pruebas unitarias y de aceptación.\nSe cuenta con los insumos necesarios para realizar las pruebas.\nSe cuenta con las herramientas necesarias para la ejecución de las pruebas.\nSe cuenta con los permisos y accesos requeridos para las pruebas.\nEl equipo de desarrollo tendrá disponibilidad para la corrección de errores.',
} as const;

/**
 * Creación y actualización del plan de pruebas de la app, fuera de la pantalla: la usan el
 * generador y el Agente de QA para guardar exactamente lo mismo.
 */
@Injectable({ providedIn: 'root' })
export class TestPlanCreationService {
  private readonly database = inject(DatabaseService);
  private readonly mapper = inject(TestPlanMapperService);
  private readonly generalSections = inject(GeneralSectionsConfigService);

  /** Nombre del plan según la plantilla de Configuración → Parámetros globales. */
  planTitle(userStories: HUData[]): string {
    return this.mapper.generateTestPlanTitle(userStories, this.generalSections.getConfig().planTitleTemplate);
  }

  /** Plan nuevo con los valores por defecto y los parámetros globales (repositorio, equipo). */
  async newDraft(userStories: HUData[], title?: string): Promise<TestPlanDraft> {
    const config = await this.generalSections.ready();
    return {
      title: title?.trim() || this.mapper.generateTestPlanTitle(userStories, config.planTitleTemplate),
      cellName: '',
      repositoryLink: config.repositoryLink,
      outOfScope: PLAN_SECTION_DEFAULTS.outOfScope,
      strategy: PLAN_SECTION_DEFAULTS.strategy,
      limitations: PLAN_SECTION_DEFAULTS.limitations,
      assumptions: PLAN_SECTION_DEFAULTS.assumptions,
      team: config.teamContent,
      userStories,
    };
  }

  isReady(): boolean {
    return this.database.isReady();
  }

  /** Guarda un plan nuevo con sus HU. Devuelve el id del plan. */
  async create(draft: TestPlanDraft): Promise<string | null> {
    const plan = this.dbPlan(draft);
    const userStories = this.mapper.mapHUListToDbUserStories(draft.userStories, plan.id!);
    return this.database.saveCompleteTestPlan(plan, userStories);
  }

  /** Actualiza un plan existente (agregar HU, secciones). Devuelve el mismo id. */
  async update(planId: string, draft: TestPlanDraft): Promise<string> {
    if (!planId) throw new Error('No se encontró el ID del plan de pruebas a actualizar');
    const { id: _ignoredId, ...plan } = this.dbPlan(draft);
    const userStories = this.mapper.mapHUListToDbUserStories(draft.userStories, planId);
    await this.database.smartUpdateTestPlan(planId, plan, userStories);
    return planId;
  }

  private dbPlan(draft: TestPlanDraft) {
    return this.mapper.createDbTestPlan(
      draft.title,
      draft.cellName,
      draft.repositoryLink,
      draft.outOfScope,
      draft.strategy,
      draft.limitations,
      draft.assumptions,
      draft.team,
    );
  }
}
