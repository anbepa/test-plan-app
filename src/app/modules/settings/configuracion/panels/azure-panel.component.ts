import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { StatusTagComponent } from '@ui/widgets/status-tag/status-tag.component';
import { AzureConnectionStore } from '../state/azure-connection.store';

/** Panel de la conexión con Azure DevOps. */
@Component({
  selector: 'app-azure-panel',
  imports: [DatePipe, FormsModule, StatusTagComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './azure-panel.component.html',
  styleUrls: ['./config-panel.scss'],
})
export class AzurePanelComponent {
  protected readonly azure = inject(AzureConnectionStore);
  /** Pide confirmar la desconexión. */
  readonly disconnectRequest = output<void>();
}
