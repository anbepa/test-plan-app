import { Component, OnInit, OnDestroy, ViewChild, HostListener, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink, NavigationEnd } from '@angular/router';
import { DbTestPlanWithRelations } from '@core/database/database.service';
import { HUData } from '@shared/models/hu-data.model';
import { ExcelMatrixExporterComponent } from '@shared/components/excel-matrix-exporter/excel-matrix-exporter.component';
import { ConfirmationModalComponent } from '@shared/components/confirmation-modal/confirmation-modal.component';
import { ExportService } from '@core/export/export.service';
import { filter, Subscription } from 'rxjs';

import { PlanHusState } from './state/plan-hus.state';

@Component({
  selector: 'app-test-plan-viewer',
  standalone: true,
  imports: [FormsModule, RouterLink, ExcelMatrixExporterComponent, ConfirmationModalComponent],
  templateUrl: './test-plan-viewer.component.html',
  styleUrls: [
    './styles/header-filters.css',
    './styles/plans-table.css',
    './styles/hu-table-detail.css',
    './styles/states-buttons.css',
    './styles/responsive.css',
    './styles/pagination-empty.css',
    './styles/mobile.css',
  ],
})
export class TestPlanViewerComponent extends PlanHusState implements OnInit, OnDestroy {
  private route = inject(ActivatedRoute);
  private exportService = inject(ExportService);

  @ViewChild('matrixExporter') matrixExporter!: ExcelMatrixExporterComponent;

  Math = Math;
  savingToDatabase: boolean = false;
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
    if (this.autoSaveTimer) {
      clearTimeout(this.autoSaveTimer);
      this.autoSaveTimer = null;
    }
    if (this.riskSaveTimer) {
      clearTimeout(this.riskSaveTimer);
      this.riskSaveTimer = null;
    }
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
    // actualiza por detrás; plan y riesgo se consultan en paralelo.
    const cached = this.databaseService.getCachedTestPlan(id);
    if (cached) {
      this.applyFullTestPlan(cached);
      this.isLoading = false;
      this.cdr.detectChanges();
    } else {
      this.isLoading = true;
    }
    try {
      this.riskStrategyData = this.createDefaultRiskStrategyData();
      this.errorRiskAI = null;
      this.loadingRiskAI = false;

      // Siempre obtener la versión completa desde la base de datos para garantizar que
      // las secciones de detalle (alcance, estrategia, supuestos, etc.) estén presentes.
      const [fullTestPlan] = await Promise.all([
        this.databaseService.getTestPlanById(id).catch((error) => {
          console.error('❌ No se pudo obtener el detalle desde la BD, usando header parcial:', error);
          return cached || (testPlan as DbTestPlanWithRelations);
        }),
        this.loadRiskStrategyFromDatabase(id),
      ]);

      if (this.loadingPlanId !== id) return; // el usuario ya eligió otro plan

      if (!fullTestPlan) {
        if (!cached) this.toastService.error('No se pudo cargar el detalle del plan de pruebas.');
        return;
      }
      this.applyFullTestPlan(fullTestPlan);
    } catch (error) {
      console.error('❌ Error al seleccionar test plan:', error);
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
      console.error('❌ Error al recargar el plan:', error);
    }
  }

  backToList() {
    this.selectedTestPlan = null;
    this.huList = [];
    this.paginatedHuList = [];
    this.huCurrentPage = 1;
    this.huTotalPages = 1;
    this.selectedHuIds = [];
    this.riskScenarioOptions = [];
    this.riskStrategyData = this.createDefaultRiskStrategyData();

    if (this.riskSaveTimer) {
      clearTimeout(this.riskSaveTimer);
      this.riskSaveTimer = null;
    }
  }

  goToCurrentDetail(): void {
    if (!this.selectedTestPlan?.id) return;

    this.router.navigate(['/viewer'], {
      queryParams: { id: this.selectedTestPlan.id },
    });
  }

  @HostListener('document:click')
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

  // === EXPORTACIÓN ===

  async exportExecutionMatrixToDOCX(hu: HUData): Promise<void> {
    if (!hu.detailedTestCases || hu.detailedTestCases.length === 0) {
      this.toastService.warning('No hay casos de prueba válidos para exportar');
      return;
    }

    try {
      await this.exportService.exportToDOCX(hu);
      this.toastService.success('Matriz (.docx) exportada exitosamente');
    } catch {
      this.toastService.error('Error al exportar la matriz (.docx)');
    }
  }

  exportExecutionMatrixToExcel(hu: HUData): void {
    if (this.matrixExporter) {
      this.matrixExporter.generateMatrixExcel(hu);
    } else {
      this.toastService.error('El componente para exportar no se ha cargado correctamente');
    }
  }

  exportExecutionMatrixToHtml(hu: HUData): void {
    if (!hu.detailedTestCases || hu.detailedTestCases.length === 0) {
      this.toastService.warning('No hay casos de prueba para exportar');
      return;
    }

    try {
      // Generar contenido HTML básico para la matriz
      let htmlContent = `
        <html>
        <head>
          <style>
            table { border-collapse: collapse; width: 100%; }
            th, td { border: 1px solid black; padding: 8px; text-align: left; }
            th { background-color: #f2f2f2; }
          </style>
        </head>
        <body>
          <h1>Matriz de Ejecución - ${hu.id}</h1>
          <table>
            <thead>
              <tr>
                <th>ID Caso</th>
                <th>Escenario</th>
                <th>Precondiciones</th>
                <th>Pasos</th>
                <th>Resultado Esperado</th>
              </tr>
            </thead>
            <tbody>
      `;

      hu.detailedTestCases.forEach((tc, index) => {
        const stepsHtml = tc.steps.map((s) => `${s.numero_paso}. ${s.accion}`).join('<br>');
        htmlContent += `
          <tr>
            <td>${hu.id}_CP${index + 1}</td>
            <td>${tc.title}</td>
            <td>${tc.preconditions}</td>
            <td>${stepsHtml}</td>
            <td>${tc.expectedResults}</td>
          </tr>
        `;
      });

      htmlContent += `
            </tbody>
          </table>
        </body>
        </html>
      `;

      this.exportService.exportToHTML(htmlContent, `Matriz_${hu.id}`);
      this.toastService.success('Matriz exportada a HTML exitosamente');
    } catch (error) {
      console.error('Error exportando a HTML:', error);
      this.toastService.error('Error al exportar la matriz a HTML');
    }
  }

  async saveToDatabase(): Promise<void> {
    if (!this.selectedTestPlan?.id) {
      this.toastService.warning('No hay test plan seleccionado');
      return;
    }

    // Mostrar toast de carga
    const loadingToastId = this.toastService.loading('Guardando cambios en la base de datos...');
    this.savingToDatabase = true;
    this.cdr.detectChanges();

    try {
      await this.autoSaveToDatabase(true);
      let riskSaveWarning = false;
      try {
        await this.autoSaveRiskStrategy(true);
      } catch (riskError) {
        riskSaveWarning = true;
        console.warn('⚠️ El plan se guardó, pero el riesgo no se pudo persistir:', riskError);
      }

      // Actualizar el toast de loading a success con el título del plan
      const planTitle = this.testPlanTitle || 'Test Plan';
      this.toastService.update(loadingToastId, {
        type: 'success',
        message: riskSaveWarning
          ? `✅ "${planTitle}" guardado. Riesgos pendientes de persistir en BD`
          : `✅ "${planTitle}" guardado exitosamente`,
        duration: 4500,
      });
    } catch (error) {
      console.error('❌ Error al guardar:', error);

      // Actualizar el toast de loading a error
      this.toastService.update(loadingToastId, {
        type: 'error',
        message: 'Error al guardar en la base de datos. Verifica la consola para más detalles',
        duration: 5000,
      });
    } finally {
      this.savingToDatabase = false;
      this.cdr.detectChanges();
    }
  }
}
