import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CellsStore } from '../state/cells.store';

/** Panel de la lista de células. */
@Component({
  selector: 'app-cells-panel',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './cells-panel.component.html',
  styleUrls: ['./config-panel.scss', './config-table.scss'],
})
export class CellsPanelComponent {
  protected readonly cells = inject(CellsStore);
}
