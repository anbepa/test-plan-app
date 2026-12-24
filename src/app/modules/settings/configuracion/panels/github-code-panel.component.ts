import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { StatusTagComponent } from '@ui/widgets/status-tag/status-tag.component';
import { CodeIndexStore } from '../state/code-index.store';
import { GithubCodeStore } from '../state/github-code.store';

/** Panel de GitHub como origen del código de la HU, con el índice de código. */
@Component({
  selector: 'app-github-code-panel',
  imports: [DatePipe, FormsModule, StatusTagComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './github-code-panel.component.html',
  styleUrls: ['./config-panel.scss', './github-code-panel.component.scss'],
})
export class GithubCodePanelComponent {
  protected readonly code = inject(GithubCodeStore);
  protected readonly codeIndex = inject(CodeIndexStore);
}
