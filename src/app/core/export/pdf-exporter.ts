import jsPDF from 'jspdf';
import autoTable, { type RowInput } from 'jspdf-autotable';
import type { AssetEvidence, HUData, PlanExecution } from '@shared/models/hu-data.model';
import type { ExecutionStorageService } from '../database/execution-storage.service';
import { EVIDENCE_PLACEHOLDER, scaleImageDimensions } from './export-image.utils';
import { escapeFilename } from './export-utils';

/** Distribución de las evidencias de un paso dentro de su celda del PDF. */
interface PdfStepLayout {
  rowIndex: number;
  evidences: AssetEvidence[];
  grid: (AssetEvidence | null)[][];
  rowHeights: number[];
  cols: number;
  rows: number;
  colWidth: number;
  maxW: number;
  maxH: number;
  notes?: string;
}

/**
 * Exporta los escenarios de UNA sola HU a PDF (matriz de ejecución).
 *
 * Replica el formato de `WordExporterComponent.downloadScenariosPdf()` usado en el
 * preview del plan, pero acotado exclusivamente a los casos de prueba de la HU
 * recibida (NO incluye el resto de HUs del plan de pruebas).
 */
export function exportScenariosToPDF(hu: HUData, planTitle?: string): void {
  if (!hu?.detailedTestCases || hu.detailedTestCases.length === 0) {
    throw new Error('No hay casos de prueba para exportar');
  }

  const norm = (value: string | undefined | null): string => (value ?? '').replace(/\s+/g, ' ').trim();

  const formatSteps = (steps: Array<{ numero_paso?: number; accion: string }> | undefined): string => {
    if (!steps || steps.length === 0) return 'No hay pasos definidos';
    return steps.map((step, i) => `${step.numero_paso ?? i + 1}. ${norm(step.accion)}`).join(' ');
  };

  const tableRows: string[][] = hu.detailedTestCases.map((tc, index) => [
    `${hu.id}_CP${index + 1}`,
    norm(tc.title) || 'Sin escenario',
    norm(tc.preconditions) || 'No especificadas',
    formatSteps(tc.steps),
    norm(tc.expectedResults) || 'No especificados',
  ]);

  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });

  const margin = 44;
  const pageWidth = doc.internal.pageSize.getWidth();
  const contentWidth = pageWidth - margin * 2;
  const idWidth = 80;
  const scenarioWidth = 150;
  const preconditionsWidth = 170;
  const stepsWidth = 190;
  const expectedWidth = Math.max(contentWidth - (idWidth + scenarioWidth + preconditionsWidth + stepsWidth), 130);

  const heading = `Matriz de Ejecución - ${hu.id}${hu.title ? ' - ' + hu.title : ''}`;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(heading, margin, margin, { maxWidth: contentWidth });

  if (planTitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.text(`Plan de pruebas: ${planTitle}`, margin, margin + 16, { maxWidth: contentWidth });
  }

  autoTable(doc, {
    startY: margin + (planTitle ? 34 : 20),
    margin: { top: margin, right: margin, bottom: margin, left: margin },
    head: [['ID Caso', 'Escenario', 'Precondiciones', 'Pasos', 'Resultado Esperado']],
    body: tableRows,
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 10,
      cellPadding: 6,
      overflow: 'linebreak',
      valign: 'top',
      textColor: [17, 24, 39],
      lineColor: [120, 120, 120],
      lineWidth: 0.5,
    },
    headStyles: {
      fillColor: [235, 235, 235],
      textColor: [17, 24, 39],
      fontStyle: 'bold',
      halign: 'center',
    },
    columnStyles: {
      0: { cellWidth: idWidth, halign: 'center', fontStyle: 'bold' },
      1: { cellWidth: scenarioWidth },
      2: { cellWidth: preconditionsWidth },
      3: { cellWidth: stepsWidth },
      4: { cellWidth: expectedWidth },
    },
    rowPageBreak: 'avoid',
    showHead: 'everyPage',
  });

  doc.save(escapeFilename(`Matriz_Ejecucion_${hu.id}_${Date.now()}.pdf`));
}

/**
 * Exporta la ejecución completa a PDF, imitando el diseño de DOCX.
 */
export async function exportExecutionToPDF(
  storageService: ExecutionStorageService,
  execution: PlanExecution,
  hu: HUData | null,
  onProgress?: (current: number, total: number) => void,
  returnBlob = false,
): Promise<void | Blob> {
  if (!execution || !execution.testCases || execution.testCases.length === 0) {
    throw new Error('No hay casos de prueba para exportar');
  }

  // Asegurar que el índice de Storage esté construido una sola vez
  await storageService.buildStorageIndex();
  const total = execution.testCases.length;

  // Tamaño personalizado cuadrado: 1583.75 pt (55.8 cm)
  const pageSize = 1583.75;
  const doc = new jsPDF({
    orientation: 'p',
    unit: 'pt',
    format: [pageSize, pageSize],
  });
  const margin = 72; // Margen de 1 pulgada (72 pt)

  // --- PRIMERA PÁGINA: TABLA DE ESCENARIOS (Normas APA) ---
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(24);
  const mainTitle = `Nombre de hu: ${hu?.title || execution.huTitle}`;
  const titleWidth = doc.getTextWidth(mainTitle);
  doc.text(mainTitle, (pageSize - titleWidth) / 2, margin + 50);

  doc.setFontSize(18);
  const subTitle = 'Reporte de Ejecución de Pruebas';
  const subTitleWidth = doc.getTextWidth(subTitle);
  doc.text(subTitle, (pageSize - subTitleWidth) / 2, margin + 100);

  // Tabla de escenarios
  const summaryHeaders = [['N°', 'Escenario de Pruebas']];
  const summaryBody = execution.testCases.map((tc, idx) => [(idx + 1).toString(), tc.title || `Escenario ${idx + 1}`]);

  autoTable(doc, {
    startY: margin + 160,
    margin: { left: margin, right: margin },
    head: summaryHeaders,
    body: summaryBody,
    theme: 'grid',
    headStyles: { fillColor: [46, 116, 181], textColor: [255, 255, 255], fontStyle: 'bold', halign: 'center' },
    bodyStyles: { textColor: [0, 0, 0], font: 'helvetica', fontSize: 11 },
    columnStyles: {
      0: { cellWidth: 50, halign: 'center' },
      1: { cellWidth: 'auto' },
    },
    styles: {
      lineWidth: 0.5,
      lineColor: [0, 0, 0],
    },
  });

  // --- CONTENIDO DE ESCENARIOS ---
  for (let index = 0; index < execution.testCases.length; index++) {
    const testCase = execution.testCases[index];
    const scenarioNumber = index + 1;
    const scenarioTitle = testCase.title?.trim()
      ? `${scenarioNumber}. ${testCase.title.trim()}`
      : `${scenarioNumber}. Escenario ${scenarioNumber}`;

    // Hydrate step evidences
    const allStepEvidences = testCase.steps.flatMap((s) => s.evidences || []);
    if (allStepEvidences.length > 0) {
      await storageService.hydrateStepEvidence(allStepEvidences);
    }

    // Report progress
    onProgress?.(index + 1, total);

    // Add new page for each scenario
    doc.addPage();

    // Scenario Title at top left of new page — wrapped to avoid overflow
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(18);
    doc.setTextColor(46, 116, 181); // #2E74B5
    const titleLines = doc.splitTextToSize(scenarioTitle, pageSize - 2 * margin);
    doc.text(titleLines, margin, margin + 20);

    // Reset text color
    doc.setTextColor(0, 0, 0);

    // Line height for font size 18 is ~22 pt; push table down if title wraps
    const titleBlockHeight = titleLines.length * 22;
    const tableStartY = margin + 20 + titleBlockHeight + 10;

    const validSteps = Array.isArray(testCase.steps) ? testCase.steps : [];
    const stepsToRender =
      validSteps.length > 0
        ? validSteps
        : [{ numero_paso: 1, accion: '', status: 'pending' as const, stepId: '', evidences: [], notes: '' }];

    const tableBody = [];
    const stepLayouts: PdfStepLayout[] = []; // Guardar info de layout por fila

    const cellWidthCol1 = 359.94; // 25% of printable width
    const cellWidthCol2 = 1079.81; // 75% of printable width
    const innerPadding = 25;

    for (let sIdx = 0; sIdx < stepsToRender.length; sIdx++) {
      const step = stepsToRender[sIdx];
      const stepNumber = step.numero_paso ?? sIdx + 1;
      const stepAction = step.accion?.trim() || `Paso ${stepNumber}`;

      const cols = Math.max(1, Number(step.evidenceColumns) || 1);
      const rowsConfig = Math.max(1, Number(step.evidenceRows) || 1);

      // Get hydrated evidences
      const hydratedEvidences = (step.evidences || []).map((ev) => {
        const cached = storageService.getCachedImage(ev.id);
        return cached ? { ...ev, base64Data: cached.base64Data } : ev;
      });

      // Calculate layout details for evidences in column 2
      // Calculate grid size
      const validCols = cols;
      let validRows = rowsConfig;
      if (hydratedEvidences.length > 0) {
        const reqRows = Math.ceil(hydratedEvidences.length / validCols);
        if (reqRows > validRows) {
          validRows = reqRows;
        }
      }

      const colWidth = (cellWidthCol2 - (validCols + 1) * innerPadding) / validCols;
      const maxW = Math.min(colWidth, validCols === 1 ? 900 : 900 / validCols);
      const maxH =
        validCols === 1 ? (validRows === 1 ? 675 : Math.min(675, 1100 / validRows)) : Math.min(450, 1100 / validRows);

      // Build grid arrays
      const grid: PdfStepLayout['grid'] = [];
      const rowHeights: number[] = [];
      let evIndex = 0;

      if (hydratedEvidences.length === 0) {
        // Empty evidence layout
        rowHeights.push(40); // Height of placeholder text
      } else {
        for (let r = 0; r < validRows; r++) {
          let maxRowHeight = 0;
          const gridRow = [];
          for (let c = 0; c < validCols; c++) {
            const ev = evIndex < hydratedEvidences.length ? hydratedEvidences[evIndex] : null;
            gridRow.push(ev);
            if (ev) {
              let h = 0;
              if (ev.type === 'csv') {
                h = (ev.tabularData?.length || 0) * 18 + 10;
              } else {
                // image dimensions
                const imgW = ev.naturalWidth || 1280;
                const imgH = ev.naturalHeight || 720;
                const dims = scaleImageDimensions(imgW, imgH, maxW, maxH);
                h = dims.height + (validCols === 1 && validRows === 1 ? 20 : 0);
                if (ev.description?.trim()) h += 20; // Espacio extra para el texto
              }
              if (h > maxRowHeight) maxRowHeight = h;
            }
            evIndex++;
          }
          grid.push(gridRow);
          rowHeights.push(maxRowHeight);
        }
      }

      const notesHeight = step.notes?.trim() ? 25 : 0;
      const totalCellHeight =
        rowHeights.reduce((sum, val) => sum + val, 0) + (rowHeights.length + 1) * innerPadding + notesHeight;

      tableBody.push([
        { content: `${stepNumber}. ${stepAction}`, styles: { minCellHeight: totalCellHeight } },
        {
          content: hydratedEvidences.length === 0 ? EVIDENCE_PLACEHOLDER : '',
          styles: { minCellHeight: totalCellHeight },
        },
      ]);

      stepLayouts.push({
        rowIndex: sIdx,
        evidences: hydratedEvidences,
        grid,
        rowHeights,
        cols: validCols,
        rows: validRows,
        colWidth,
        maxW,
        maxH,
        notes: step.notes,
      });
    }

    autoTable(doc, {
      startY: tableStartY,
      margin: { left: margin, right: margin },
      head: [['Paso a paso', 'Evidencias']],
      body: tableBody,
      theme: 'grid',
      rowPageBreak: 'avoid',
      headStyles: { fillColor: [46, 116, 181], textColor: [255, 255, 255], fontStyle: 'bold', halign: 'center' },
      styles: {
        lineWidth: 0.5,
        lineColor: [0, 0, 0],
        textColor: [0, 0, 0],
        font: 'helvetica',
        fontSize: 11,
        valign: 'top',
        cellPadding: 8,
      },
      columnStyles: {
        0: { cellWidth: cellWidthCol1 },
        1: { cellWidth: cellWidthCol2 },
      },
      didDrawCell: (data) => {
        if (data.section === 'body' && data.column.index === 1) {
          const layout = stepLayouts.find((l) => l.rowIndex === data.row.index);
          if (!layout) return;

          const cellX = data.cell.x;
          const cellY = data.cell.y;

          if (layout.evidences.length === 0) {
            // Draw placeholder text vertically centered in cell
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(11);
            // Draw text underlined
            const textW = doc.getTextWidth(EVIDENCE_PLACEHOLDER);
            const textX = cellX + (cellWidthCol2 - textW) / 2;
            const textY = cellY + (data.cell.height + 11) / 2 - 3;
            doc.text(EVIDENCE_PLACEHOLDER, textX, textY);
            // Draw underline line
            doc.setDrawColor(0);
            doc.setLineWidth(0.5);
            doc.line(textX, textY + 2, textX + textW, textY + 2);
          } else {
            // Draw grid of evidences
            let currentY = cellY + innerPadding;
            for (let r = 0; r < layout.rows; r++) {
              const rowH = layout.rowHeights[r];
              for (let c = 0; c < layout.cols; c++) {
                const currentX = cellX + innerPadding + c * (layout.colWidth + innerPadding);
                const ev = layout.grid[r]?.[c];

                // Draw grid cell border whenever grid has more than 1 slot
                if (layout.cols > 1 || layout.rows > 1) {
                  doc.setDrawColor(0);
                  doc.setLineWidth(0.5);
                  doc.rect(currentX, currentY, layout.colWidth, rowH);
                }

                if (ev) {
                  if (ev.type === 'csv') {
                    // Draw subtable using autoTable nested.
                    // IMPORTANT: do NOT use tableWidth — with many columns that
                    // makes each column a few pt wide (headers split character-by-character).
                    // Instead constrain via right margin so autoTable distributes
                    // column widths proportionally within the available slot.
                    const hasHeader = ev.csvConfig?.hasHeader ?? true;
                    const tableRows = (ev.tabularData ?? []) as RowInput[];
                    const csvRightMargin = pageSize - (currentX + layout.colWidth);
                    autoTable(doc, {
                      startY: currentY,
                      margin: { left: currentX, right: Math.max(csvRightMargin, 0) },
                      head: hasHeader ? [tableRows[0]] : undefined,
                      body: hasHeader ? tableRows.slice(1) : tableRows,
                      theme: 'grid',
                      styles: {
                        fontSize: 6,
                        cellPadding: 1.5,
                        lineWidth: 0.3,
                        lineColor: [226, 232, 240],
                        overflow: 'linebreak',
                        minCellWidth: 15,
                      },
                      headStyles: {
                        fillColor: [241, 245, 249],
                        textColor: [0, 0, 0],
                        fontStyle: 'bold',
                        fontSize: 6,
                      },
                      didParseCell: (cellData) => {
                        const rIdx = cellData.row.index + (hasHeader ? 1 : 0);
                        if (ev.rowColors && ev.rowColors[rIdx] && ev.rowColors[rIdx] !== 'transparent') {
                          const hex = ev.rowColors[rIdx].replace('#', '');
                          const rVal = parseInt(hex.substring(0, 2), 16);
                          const gVal = parseInt(hex.substring(2, 4), 16);
                          const bVal = parseInt(hex.substring(4, 6), 16);
                          cellData.cell.styles.fillColor = [rVal, gVal, bVal];
                        }
                      },
                    });
                  } else if (ev.base64Data) {
                    // Draw image (and optional description above it)
                    try {
                      const format = ev.base64Data.match(/data:image\/([a-zA-Z]+);/)?.[1] || 'PNG';
                      const imgW = ev.naturalWidth || 1280;
                      const imgH = ev.naturalHeight || 720;

                      const descStr = ev.description?.trim() || '';
                      const descLineH = descStr ? 20 : 0;
                      const p = 8; // padding inside the border

                      // ─── 1. Dibujar borde PRIMERO — siempre cubriendo la celda de la grilla ───
                      doc.setDrawColor(0);
                      doc.setLineWidth(0.5);
                      doc.rect(currentX, currentY, layout.colWidth, rowH);

                      // ─── 2. Descripción ARRIBA (dentro del borde) ───
                      if (descStr) {
                        doc.setFont('helvetica', 'italic');
                        doc.setFontSize(9);
                        doc.setTextColor(85, 85, 85);
                        const descW = doc.getTextWidth(descStr);
                        const descX = currentX + (layout.colWidth - descW) / 2;
                        doc.text(descStr, descX, currentY + p + 10);
                        doc.setTextColor(0, 0, 0);
                      }

                      // ─── 3. Imagen centrada DEBAJO de la descripción ───
                      const availH = rowH - descLineH - 2 * p;
                      const availW = layout.colWidth - 2 * p;
                      const fitDims = scaleImageDimensions(imgW, imgH, availW, availH);
                      const imageX = currentX + (layout.colWidth - fitDims.width) / 2;
                      const imgY = currentY + descLineH + p + Math.max(0, (availH - fitDims.height) / 2);
                      doc.addImage(ev.base64Data, format, imageX, imgY, fitDims.width, fitDims.height);
                    } catch (err) {
                      console.error('Error drawing image inside autoTable cell:', err);
                    }
                  }
                }
              }
              currentY += rowH + innerPadding;
            }

            // Draw notes if any
            if (layout.notes?.trim()) {
              doc.setFont('helvetica', 'bold');
              doc.setFontSize(10);
              const notesX = cellX + innerPadding;
              const notesY = currentY;
              doc.text('Nota: ', notesX, notesY);
              const labelW = doc.getTextWidth('Nota: ');
              doc.setFont('helvetica', 'italic');
              doc.text(layout.notes, notesX + labelW, notesY);
            }
          }
        }
      },
    });

    // Resultado Esperado (Usando autoTable para asegurar ajuste perfecto y saltos de página)
    const finalY = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
    autoTable(doc, {
      startY: finalY + 30,
      margin: { left: margin, right: margin },
      body: [
        [
          { content: 'Resultado Esperado:', styles: { fontStyle: 'bold', cellWidth: 120 } },
          { content: testCase.expectedResults || 'N/A', styles: { fontStyle: 'normal' } },
        ],
      ],
      theme: 'plain',
      styles: { fontSize: 11, cellPadding: 5, overflow: 'linebreak' },
    });
  }

  const filename = escapeFilename(`Ejecución - ${hu?.title || execution.huTitle}.pdf`);
  if (returnBlob) {
    return doc.output('blob');
  }
  doc.save(filename);
}
