import { ChangeDetectionStrategy, Component, inject, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StatusTagComponent } from '@ui/widgets/status-tag/status-tag.component';
import { CopilotConnectionStore } from '../state/copilot-connection.store';

/** Panel de GitHub Models (Copilot). */
@Component({
  selector: 'app-github-models-panel',
  imports: [FormsModule, RouterLink, StatusTagComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './github-models-panel.component.html',
  styleUrls: ['./config-panel.scss', './github-models-panel.component.scss'],
})
export class GithubModelsPanelComponent {
  protected readonly copilot = inject(CopilotConnectionStore);
  /** Pide confirmar la desconexión. */
  readonly disconnectRequest = output<void>();
}
