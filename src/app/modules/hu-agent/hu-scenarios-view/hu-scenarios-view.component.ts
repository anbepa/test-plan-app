import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { ToastService } from '@core/services/toast.service';
import { ExportService } from '@infrastructure/helpers/export/export.service';
import { ConfirmationModalComponent } from '@shared/components/confirmation-modal/confirmation-modal.component';
import { ExcelMatrixExporterComponent } from '@shared/components/excel-matrix-exporter/excel-matrix-exporter.component';
import { ClickBoundaryDirective } from '@shared/directives/click-boundary.directive';
import { describeError } from '@shared/utils/error-message';
import { logError } from '@shared/utils/log-error';
import { HuAgentChatComponent } from './hu-agent-chat/hu-agent-chat.component';
import { ScenarioEditingStore } from './state/scenario-editing.store';
import { ScenarioRefineStore } from './state/scenario-refine.store';
import { ScenarioSelectionStore } from './state/scenario-selection.store';
import { ScenariosStore } from './state/scenarios.store';

/** Escenarios de una HU: ver, buscar, editar a mano o con IA y exportar. */
@Component({
  selector: 'app-hu-scenarios-view',
  imports: [
    ClickBoundaryDirective,
    FormsModule,
    ExcelMatrixExporterComponent,
    ConfirmationModalComponent,
    HuAgentChatComponent,
  ],
  providers: [ScenariosStore, ScenarioEditingStore, ScenarioSelectionStore, ScenarioRefineStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './hu-scenarios-view.component.html',
  styleUrls: [
    './styles/table.scss',
    './styles/toolbar.scss',
    './styles/editing.scss',
    './styles/editing-steps.scss',
    './styles/search.scss',
    './styles/refine-panel.scss',
    './styles/mobile.scss',
  ],
})
export class HuScenariosViewComponent implements OnInit {
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly toast = inject(ToastService);
  private readonly exporter = inject(ExportService);
  private readonly matrixExporter = viewChild.required<ExcelMatrixExporterComponent>('matrixExporter');

  readonly scenarios = inject(ScenariosStore);
  readonly editing = inject(ScenarioEditingStore);
  readonly selection = inject(ScenarioSelectionStore);
  readonly refine = inject(ScenarioRefineStore);

  readonly scopeExpanded = signal(false);
  readonly exportMenuOpen = signal(false);
  readonly search = signal('');
  /** Casos que coinciden con la búsqueda, con su lugar en la matriz (de ahí sale su número). */
  protected readonly foundCases = computed(() => {
    const query = this.search().toLowerCase();
    return this.scenarios
      .cases()
      .map((tc, index) => ({ tc, index }))
      .filter(
        ({ tc }) =>
          !query.trim() ||
          [tc.title, tc.preconditions, tc.expectedResults].some((text) => text?.toLowerCase().includes(query)),
      );
  });

  ngOnInit(): void {
    const state = this.router.getCurrentNavigation()?.extras.state || history.state;
    if (state?.hu) {
      void this.scenarios.open(state.hu, state.testPlanId || '', state.testPlanTitle || '');
      return;
    }
    // Al recargar la página no hay estado de navegación: la HU se recupera por la URL.
    const params = this.route.snapshot.queryParamMap;
    const huId = params.get('huId');
    if (huId) void this.recover(huId, params.get('testPlanId') || '');
    else this.toast.warning('No se encontró la HU seleccionada');
  }

  private async recover(huId: string, testPlanId: string): Promise<void> {
    const found = await this.scenarios.openFromDatabase(huId, testPlanId);
    if (!found) this.goToPlanDetail();
  }

  editMatrix(): void {
    this.selection.clear();
    this.editing.open();
  }

  protected lines(text: string): string[] {
    return (text || '').split('\n').filter((line) => line.trim());
  }

  toggleExportMenu(event: Event): void {
    event.stopPropagation();
    this.exportMenuOpen.update((open) => !open);
  }

  async exportMatrix(format: 'docx' | 'xlsx' | 'pdf'): Promise<void> {
    const hu = this.scenarios.hu();
    if (!hu) return;
    // Se cierra antes de esperar la carga de la librería de exportación.
    this.exportMenuOpen.set(false);
    if (format === 'docx') {
      this.exporter.exportToDOCX(hu);
    } else if (format === 'xlsx') {
      this.matrixExporter().generateMatrixExcel(hu);
    } else {
      try {
        // Solo los escenarios de ESTA HU, no los del plan completo.
        await this.exporter.exportScenariosToPDF(hu, this.scenarios.testPlanTitle());
        this.toast.success('Escenarios PDF descargados exitosamente');
      } catch (error) {
        logError('Error al generar el PDF de escenarios', error);
        this.toast.error(describeError(error, 'Error al generar el PDF de escenarios'));
      }
    }
  }

  goToPlansList(): void {
    this.router.navigate(['/viewer']);
  }

  goToPlanDetail(): void {
    const id = this.scenarios.testPlanId();
    if (id) this.router.navigate(['/viewer'], { queryParams: { id } });
    else this.goToPlansList();
  }
}
