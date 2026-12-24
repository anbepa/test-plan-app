import { Component, Input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { GithubModelsState } from '../state/github-models.state';
import { StatusTagComponent } from '@ui/widgets/status-tag/status-tag.component';

/** Panel de GitHub Models (Copilot). El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-github-models-panel',
  standalone: true,
  imports: [FormsModule, RouterLink, StatusTagComponent],
  templateUrl: './github-models-panel.component.html',
  styleUrls: ['./config-panel.scss', './github-models-panel.component.scss'],
})
export class GithubModelsPanelComponent {
  @Input({ required: true }) vm!: GithubModelsState;
  /** Pide confirmar la desconexión. */
  readonly disconnectRequest = output<void>();
}
