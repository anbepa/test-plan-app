import { Component, OnInit, OnDestroy, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink, NavigationEnd } from '@angular/router';
import { DbTestPlanWithRelations } from '@domain/usecases/data/database.service';
import { ConfirmationModalComponent } from '@shared/components/confirmation-modal/confirmation-modal.component';
import { filter, Subscription } from 'rxjs';

import { PlanHusState } from './state/plan-hus.state';
import { logError } from '@shared/utils/log-error';

@Component({
  selector: 'app-test-plan-viewer',
  standalone: true,
  imports: [FormsModule, RouterLink, ConfirmationModalComponent],
  templateUrl: './test-plan-viewer.component.html',
  styleUrls: [
    './styles/header-filters.scss',
    './styles/plans-table.scss',
    './styles/hu-table-detail.scss',
    './styles/states-buttons.scss',
    './styles/responsive.scss',
    './styles/pagination-empty.scss',
    './styles/mobile.scss',
  ],
  host: {
    'document:click': 'onDocumentClick()',
  },
})
export class TestPlanViewerComponent extends PlanHusState implements OnInit, OnDestroy {
  private route = inject(ActivatedRoute);

  Math = Math;
  private queryParamsSub?: Subscription;
  private routerEventsSub?: Subscription;

  async ngOnInit() {
    // Con ?id= se abre el detalle directo: la lista de planes se carga por detrás
    // en lugar de esperar a que termine antes de pedir el plan.
    const initialId = this.route.snapshot.queryParamMap.get('id');
    if (initialId) {
      void this.loadTestPlans(false);
      await this.selectTestPlan({ id: initialId });
    } else {
      await this.loadTestPlans();
    }

    this.queryParamsSub = this.route.queryParams.subscribe(async (params) => {
      const id = params['id'];
      if (!id || id === this.selectedTestPlan?.id || id === this.loadingPlanId) return;
      const testPlan = this.testPlans.find((tp) => tp.id === id) || { id };
      this.selectTestPlan(testPlan);
    });

    // Detectar cuando vuelves a esta ruta (ej: después de agregar HU desde generator)
    // Esto recarga el plan actual para reflejar cambios
    this.routerEventsSub = this.router.events
      .pipe(filter((event) => event instanceof NavigationEnd))
      .subscribe(async () => {
        if (this.selectedTestPlan?.id) {
          // Pequeño delay para asegurar que el componente ha terminado de renderizar
          setTimeout(async () => {
            if (this.selectedTestPlan?.id) {
              await this.reloadCurrentTestPlan();
            }
          }, 100);
        }
      });
  }

  ngOnDestroy(): void {
    if (this.queryParamsSub) {
      this.queryParamsSub.unsubscribe();
    }
    if (this.routerEventsSub) {
      this.routerEventsSub.unsubscribe();
    }
  }

  /** Plan que se está cargando, para no lanzar la misma carga dos veces. */
  private loadingPlanId: string | null = null;

  override async selectTestPlan(testPlan: Partial<DbTestPlanWithRelations>) {
    const id = testPlan.id!;
    this.loadingPlanId = id;
    // Se muestra al instante la última versión cargada del plan (si existe) y se
    // actualiza por detrás.
    const cached = this.databaseService.getCachedTestPlan(id);
    if (cached) {
      this.applyFullTestPlan(cached);
      this.isLoading = false;
      this.cdr.detectChanges();
    } else {
      this.isLoading = true;
    }
    try {
      // Siempre obtener la versión completa desde la base de datos para garantizar que
      // las secciones de detalle (alcance, estrategia, supuestos, etc.) estén presentes.
      const fullTestPlan = await this.databaseService.getTestPlanById(id).catch((error) => {
        logError('No se pudo obtener el detalle desde la BD, usando header parcial', error);
        return cached || (testPlan as DbTestPlanWithRelations);
      });

      if (this.loadingPlanId !== id) return; // el usuario ya eligió otro plan

      if (!fullTestPlan) {
        if (!cached) this.toastService.error('No se pudo cargar el detalle del plan de pruebas.');
        return;
      }
      this.applyFullTestPlan(fullTestPlan);
    } catch (error) {
      logError('Error al seleccionar test plan', error);
      this.toastService.error('Ocurrió un error al cargar el plan de pruebas.');
    } finally {
      if (this.loadingPlanId === id) {
        this.loadingPlanId = null;
        this.isLoading = false;
      }
      this.cdr.detectChanges();
    }
  }

  private applyFullTestPlan(fullTestPlan: DbTestPlanWithRelations): void {
    const samePlan = this.selectedTestPlan?.id === fullTestPlan.id;
    const page = this.huCurrentPage;
    this.selectedTestPlan = fullTestPlan;
    this.testPlanTitle = fullTestPlan.title || '';
    this.repositoryLink = fullTestPlan.repository_link || '';
    this.outOfScopeContent = fullTestPlan.out_of_scope || '';
    this.strategyContent = fullTestPlan.strategy || '';
    this.limitationsContent = fullTestPlan.limitations || '';
    this.assumptionsContent = fullTestPlan.assumptions || '';
    this.teamContent = fullTestPlan.team || '';
    this.convertDbTestPlanToHUList(fullTestPlan);
    // Al refrescar el mismo plan se conserva la página en la que estaba el usuario.
    if (samePlan && page > 1 && page <= this.huTotalPages) {
      this.huCurrentPage = page;
      this.updateHuPagination();
    }
  }

  /**
   * Recarga el plan actual desde la base de datos para reflejar cambios recientes
   * (ej: después de agregar HUs desde el generador)
   */
  private async reloadCurrentTestPlan(): Promise<void> {
    if (!this.selectedTestPlan?.id) {
      return;
    }

    try {
      const fullTestPlan = await this.databaseService.getTestPlanById(this.selectedTestPlan.id);
      if (fullTestPlan) {
        this.selectedTestPlan = fullTestPlan;
        this.convertDbTestPlanToHUList(fullTestPlan);
        this.cdr.detectChanges();
      }
    } catch (error) {
      logError('Error al recargar el plan', error);
    }
  }

  backToList() {
    this.selectedTestPlan = null;
    this.huList = [];
    this.paginatedHuList = [];
    this.huCurrentPage = 1;
    this.huTotalPages = 1;
    this.selectedHuIds = [];
  }

  goToCurrentDetail(): void {
    if (!this.selectedTestPlan?.id) return;

    this.router.navigate(['/viewer'], {
      queryParams: { id: this.selectedTestPlan.id },
    });
  }

  onDocumentClick(): void {
    this.huActionsMenuOpenId = null;
  }

  openGeneralSectionsView(): void {
    if (!this.selectedTestPlan?.id) {
      this.toastService.warning('No hay un plan de pruebas seleccionado.');
      return;
    }

    this.router.navigate(['/viewer/general-sections', this.selectedTestPlan.id], {
      state: {
        testPlanTitle: this.testPlanTitle || '',
      },
    });
  }

  openRiskStrategyView(): void {
    if (!this.selectedTestPlan?.id) {
      this.toastService.warning('No hay un plan de pruebas seleccionado.');
      return;
    }

    this.router.navigate(['/viewer/risk-strategy', this.selectedTestPlan.id], {
      state: {
        testPlanTitle: this.testPlanTitle || '',
      },
    });
  }

  openPreview(): void {
    if (!this.selectedTestPlan?.id) {
      this.toastService.warning('No hay un plan de pruebas seleccionado.');
      return;
    }
    this.router.navigate(['/preview', this.selectedTestPlan.id]);
  }
}
