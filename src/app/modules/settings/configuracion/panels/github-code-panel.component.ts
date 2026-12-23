import { Component, Input } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { GithubCodeState } from '../state/github-code.state';
import { StatusTagComponent } from '@ui/widgets/status-tag/status-tag.component';

/** Panel de GitHub como origen del código de la HU, con el índice de código. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-github-code-panel',
  standalone: true,
  imports: [DatePipe, FormsModule, StatusTagComponent],
  templateUrl: './github-code-panel.component.html',
  styleUrls: ['./config-panel.scss', './github-code-panel.component.scss'],
})
export class GithubCodePanelComponent {
  @Input({ required: true }) vm!: GithubCodeState;
}
