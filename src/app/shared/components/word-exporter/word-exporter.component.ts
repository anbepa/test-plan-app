import { Component, inject, input, ChangeDetectionStrategy, ChangeDetectorRef } from '@angular/core';

import { drawScenarioMatrix, MATRIX_MARGIN, scenarioRows } from '@infrastructure/helpers/export/pdf-matrix';
import { ToastService } from '@core/services/toast.service';
import { HUData } from '@domain/models/hu-data.model';
import { logError } from '@shared/utils/log-error';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-word-exporter',
  imports: [],
  templateUrl: './word-exporter.component.html',
  styleUrl: './word-exporter.component.scss',
})
export class WordExporterComponent {
  private readonly cdr = inject(ChangeDetectorRef);
  readonly testPlanTitle = input<string>('');
  readonly repositoryLink = input<string>('');
  readonly outOfScopeContent = input<string>('');
  readonly strategyContent = input<string>('');
  readonly limitationsContent = input<string>('');
  readonly assumptionsContent = input<string>('');
  readonly teamContent = input<string>('');
  readonly huList = input<HUData[]>([]);

  isExporting: boolean = false;
  private toastService = inject(ToastService);

  async downloadScenariosPdf(): Promise<void> {
    if (!this.testPlanTitle() || this.huList().length === 0) {
      this.toastService.warning('No hay información completa para generar los escenarios');
      return;
    }

    try {
      const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
        import('jspdf'),
        import('jspdf-autotable'),
      ]);
      const tableRows = this.huList().flatMap((hu) => scenarioRows(hu, false));

      if (tableRows.length === 0) {
        this.toastService.warning('No se encontraron escenarios para exportar');
        return;
      }

      const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(16);
      doc.text(`Matriz de Ejecución - ${this.testPlanTitle()}`, MATRIX_MARGIN, MATRIX_MARGIN);
      drawScenarioMatrix(doc, autoTable, tableRows, MATRIX_MARGIN + 20);

      const fileName = `Matriz_Ejecucion_${this.testPlanTitle().replace(/[^a-zA-Z0-9]/g, '_')}_${new Date().getTime()}.pdf`;
      doc.save(fileName);

      this.toastService.success('Matriz de ejecución PDF descargada exitosamente');
    } catch (error) {
      logError('Error generando matriz de ejecución PDF', error);
      this.toastService.error('Error al generar la matriz de ejecución PDF');
    }
  }

  async exportToWord(): Promise<void> {
    if (!this.testPlanTitle() || this.huList().length === 0) {
      this.toastService.warning('No hay información completa para generar el documento');
      return;
    }

    try {
      this.isExporting = true;

      const { buildPlanDocument } = await import('./plan-word-document');
      const blob = await buildPlanDocument({
        title: this.testPlanTitle(),
        repositoryLink: this.repositoryLink(),
        outOfScope: this.outOfScopeContent(),
        strategy: this.strategyContent(),
        limitations: this.limitationsContent(),
        assumptions: this.assumptionsContent(),
        team: this.teamContent(),
        huList: this.huList(),
      });
      const fileName = `Plan_de_Pruebas_${this.testPlanTitle().replace(/[^a-zA-Z0-9]/g, '_')}_${new Date().getTime()}.docx`;

      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      link.click();

      window.URL.revokeObjectURL(url);

      this.toastService.success('Documento Word descargado exitosamente con formato APA');
    } catch (error) {
      logError('Error exportando a Word', error);
      this.toastService.error('Error al generar el documento Word');
    } finally {
      this.isExporting = false;
      this.cdr.markForCheck();
    }
  }
}
