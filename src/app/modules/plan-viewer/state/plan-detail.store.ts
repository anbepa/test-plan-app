import { Injectable, inject } from '@angular/core';
import { ToastService } from '@core/services/toast.service';
import { DbTestPlanWithRelations } from '@domain/models/database.model';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { TestPlanMapperService } from '@domain/usecases/data/test-plan-mapper.service';
import { logError } from '@shared/utils/log-error';
import { PlanListItem } from '../plan-list.utils';
import { PlanHusStore } from './plan-hus.store';
import { PlanListStore } from './plan-list.store';
import { PlanSectionsStore } from './plan-sections.store';

/** Abrir, recargar y cerrar el detalle de un plan. */
@Injectable()
export class PlanDetailStore {
  private readonly databaseService = inject(DatabaseService);
  private readonly mapper = inject(TestPlanMapperService);
  private readonly toastService = inject(ToastService);
  private readonly list = inject(PlanListStore);
  private readonly plan = inject(PlanSectionsStore);
  private readonly hus = inject(PlanHusStore);

  /** Plan que se está cargando, para no lanzar la misma carga dos veces. */
  private loadingPlanId: string | null = null;

  /** Abre el plan de la dirección (`?id=`), salvo que ya esté abierto o cargando. */
  openFromUrl(id: string | undefined): void {
    if (!id || id === this.list.selectedTestPlan()?.id || id === this.loadingPlanId) return;
    void this.selectTestPlan(this.list.testPlans().find((plan) => plan.id === id) || { id });
  }

  async selectTestPlan(testPlan: PlanListItem): Promise<void> {
    const id = testPlan.id!;
    this.loadingPlanId = id;
    // Se muestra al instante la última versión cargada del plan (si existe) y se
    // actualiza por detrás.
    const cached = this.databaseService.getCachedTestPlan(id);
    if (cached) this.show(cached);
    this.list.isLoading.set(!cached);
    try {
      // Siempre obtener la versión completa desde la base de datos para garantizar que
      // las secciones de detalle (alcance, estrategia, supuestos, etc.) estén presentes.
      const fullTestPlan = await this.databaseService.getTestPlanById(id);
      if (this.loadingPlanId !== id) return; // el usuario ya eligió otro plan
      if (fullTestPlan) this.show(fullTestPlan);
      else if (!cached) this.toastService.error('No se pudo cargar el detalle del plan de pruebas.');
    } catch (error) {
      logError('Error al seleccionar test plan', error);
      this.toastService.error('Ocurrió un error al cargar el plan de pruebas.');
    } finally {
      if (this.loadingPlanId === id) {
        this.loadingPlanId = null;
        this.list.isLoading.set(false);
      }
    }
  }

  /** Vuelve a leer el plan abierto (por ejemplo, después de agregar una HU en el generador). */
  async reload(): Promise<void> {
    const id = this.list.selectedTestPlan()?.id;
    if (!id) return;
    try {
      const fullTestPlan = await this.databaseService.getTestPlanById(id);
      if (fullTestPlan) this.show(fullTestPlan);
    } catch (error) {
      logError('Error al recargar el plan', error);
    }
  }

  close(): void {
    this.list.selectedTestPlan.set(null);
    this.hus.show([]);
  }

  private show(testPlan: DbTestPlanWithRelations): void {
    const samePlan = this.list.selectedTestPlan()?.id === testPlan.id;
    const page = this.hus.currentPage();
    this.list.selectedTestPlan.set(testPlan);
    this.hus.show(this.mapper.mapDbTestPlanToHUList(testPlan));
    // Al refrescar el mismo plan se conserva la página en la que estaba el usuario.
    if (samePlan && page <= this.hus.totalPages()) this.hus.currentPage.set(page);
  }
}
