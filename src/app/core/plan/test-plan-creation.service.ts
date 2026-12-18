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
