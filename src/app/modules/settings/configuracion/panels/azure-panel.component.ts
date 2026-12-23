import { Component, Input, output } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AzureConnectionState } from '../state/azure-connection.state';
import { StatusTagComponent } from '@ui/widgets/status-tag/status-tag.component';

/** Panel de la conexión con Azure DevOps. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-azure-panel',
  standalone: true,
  imports: [DatePipe, FormsModule, StatusTagComponent],
  templateUrl: './azure-panel.component.html',
  styleUrls: ['./config-panel.scss'],
})
export class AzurePanelComponent {
  @Input({ required: true }) vm!: AzureConnectionState;
  /** Pide confirmar la desconexión. */
  readonly disconnectRequest = output<void>();
}
