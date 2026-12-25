import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AssetEvidence, ExecutionStep } from '@domain/models/hu-data.model';
import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { FocusOnOpenDirective } from '@shared/directives/focus-on-open.directive';
import { TableCellView, tableView } from '@shared/utils/table-view';
import { EvidenceStore } from '../state/evidence.store';

/** Evidencias del paso activo: subir, pegar, describir y abrir. */
@Component({
  selector: 'app-step-evidence',
  imports: [FocusOnOpenDirective, BackdropDirective, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './step-evidence.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './step-evidence.component.scss'],
})
export class StepEvidenceComponent {
  protected readonly evidence = inject(EvidenceStore);
  readonly step = input.required<ExecutionStep>();

  /** Esquina de la tabla para la miniatura; de un Excel se muestra más, para reconocerlo por su formato. */
  protected peek(evidence: AssetEvidence): TableCellView[][] {
    const [rows, columns] = evidence.tableFormat ? [7, 5] : [3, 2];
    const cellsOf = tableView(evidence);
    return (evidence.tabularData ?? []).slice(0, rows).map((_, row) =>
      cellsOf(row)
        .filter(({ column }) => column < columns)
        .map((cell) => ({ ...cell, colSpan: Math.min(cell.colSpan, columns - cell.column) })),
    );
  }
}
