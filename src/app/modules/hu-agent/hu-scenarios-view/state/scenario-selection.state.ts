import { Directive, viewChild } from '@angular/core';
import { inject } from '@angular/core';
import { ExcelMatrixExporterComponent } from '@shared/components/excel-matrix-exporter/excel-matrix-exporter.component';
import { DetailedTestCase } from '@domain/models/hu-data.model';
import { ExportService } from '@infrastructure/helpers/export/export.service';
import { describeError } from '@shared/utils/error-message';
import { ScenarioEditingState } from './scenario-editing.state';
import { logError } from '@shared/utils/log-error';

/** Búsqueda, selección, eliminación y exportación de escenarios. */
@Directive()
export abstract class ScenarioSelectionState extends ScenarioEditingState {
  private exportService = inject(ExportService);

  readonly matrixExporter = viewChild<ExcelMatrixExporterComponent>('matrixExporter');
  testPlanTitle: string = '';
  exportMenuOpen: boolean = false;
  tcSearch: string = '';
  isDeleteModalOpen: boolean = false;
  deleteModalTitle: string = 'Eliminar Caso de Prueba';
  deleteModalMessage: string = '';
  private pendingDeleteTestCaseIndexes: number[] = [];

  onTestCaseSelectionChange(index: number, isChecked: boolean): void {
    if (isChecked) {
      if (!this.selectedTestCaseIndexes.includes(index)) {
        this.selectedTestCaseIndexes.push(index);
      }
    } else {
      this.selectedTestCaseIndexes = this.selectedTestCaseIndexes.filter((i) => i !== index);
    }
    this.cdr.detectChanges();
  }

  isTestCaseSelected(index: number): boolean {
    return this.selectedTestCaseIndexes.includes(index);
  }

  areAllTestCasesSelected(): boolean {
    if (!this.hu || !this.hu.detailedTestCases || this.hu.detailedTestCases.length === 0) return false;
    return this.selectedTestCaseIndexes.length === this.hu.detailedTestCases.length;
  }

  onToggleSelectAllTestCases(isChecked: boolean): void {
    if (isChecked) {
      this.selectedTestCaseIndexes = this.hu?.detailedTestCases?.map((_, i) => i) || [];
    } else {
      this.selectedTestCaseIndexes = [];
    }
    this.cdr.detectChanges();
  }

  requestDeleteSelectedTestCases(): void {
    if (this.selectedTestCaseIndexes.length === 0) return;
    this.pendingDeleteTestCaseIndexes = [...this.selectedTestCaseIndexes];
    this.deleteModalTitle = 'Eliminar Casos de Prueba';
    this.deleteModalMessage = `¿Estás seguro de que deseas eliminar ${this.selectedTestCaseIndexes.length} caso(s) de prueba?`;
    this.isDeleteModalOpen = true;
  }

  onConfirmDeleteTestCase(): void {
    if (!this.hu) return;
    const indices = this.pendingDeleteTestCaseIndexes.sort((a, b) => b - a);
    const deletedCount = indices.length;
    for (const idx of indices) {
      if (this.hu.detailedTestCases && idx < this.hu.detailedTestCases.length) {
        this.hu.detailedTestCases.splice(idx, 1);
      }
    }
    this.selectedTestCaseIndexes = [];
    this.pendingDeleteTestCaseIndexes = [];
    // BUG 2: mensaje que refleja cuantos se eliminaron, no el total guardado.
    const msg =
      deletedCount === 1 ? 'Escenario eliminado correctamente' : `${deletedCount} escenarios eliminados correctamente`;
    this.saveData(msg);
    this.isDeleteModalOpen = false;
    this.cdr.detectChanges();
  }

  onCancelDeleteTestCase(): void {
    this.isDeleteModalOpen = false;
    this.pendingDeleteTestCaseIndexes = [];
  }

  handleMenuEdit(index: number, event: Event): void {
    event.stopPropagation();
    this.startEditTestCase(index);
  }

  toggleExportMenu(event: Event): void {
    event.stopPropagation();
    this.exportMenuOpen = !this.exportMenuOpen;
  }

  async exportMatrix(format: 'docx' | 'xlsx' | 'pdf', event: Event): Promise<void> {
    event.stopPropagation();
    if (!this.hu) return;

    // Cerrar el menú antes de esperar la carga de la librería de exportación.
    this.exportMenuOpen = false;

    if (format === 'docx') {
      this.exportService.exportToDOCX(this.hu);
    } else if (format === 'xlsx') {
      this.matrixExporter()?.generateMatrixExcel(this.hu);
    } else if (format === 'pdf') {
      try {
        // Solo los escenarios de ESTA HU, no los del plan completo.
        await this.exportService.exportScenariosToPDF(this.hu, this.testPlanTitle);
        this.toastService.success('Escenarios PDF descargados exitosamente');
      } catch (error) {
        logError('Error generando escenarios PDF', error);
        this.toastService.error(describeError(error, 'Error al generar el PDF de escenarios'));
      }
    }
  }

  filteredTestCases(): DetailedTestCase[] {
    const testCases = this.hu?.detailedTestCases ?? [];
    if (!this.tcSearch.trim()) return testCases;

    const q = this.tcSearch.toLowerCase();
    return testCases.filter(
      (tc: DetailedTestCase) =>
        tc.title?.toLowerCase().includes(q) ||
        tc.preconditions?.toLowerCase().includes(q) ||
        tc.expectedResults?.toLowerCase().includes(q),
    );
  }

  getOriginalIndex(tc: any): number {
    return this.hu?.detailedTestCases?.indexOf(tc) ?? 0;
  }

  splitLines(text: string): string[] {
    return text ? text.split('\n').filter((line) => line.trim()) : [];
  }
}
