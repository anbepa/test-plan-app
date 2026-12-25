import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RiskMatrixStore } from '../state/risk-matrix.store';

/** Panel de la matriz de riesgos. */
@Component({
  selector: 'app-risk-matrix-panel',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './risk-matrix-panel.component.html',
  styleUrls: ['./config-panel.scss'],
})
export class RiskMatrixPanelComponent {
  protected readonly risk = inject(RiskMatrixStore);
}
