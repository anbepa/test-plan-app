import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ReportExportState } from '../state/report-export.state';

/** Último reporte Serenity y su publicación en Azure DevOps. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-serenity-history-modal',
  standalone: true,
  imports: [BackdropDirective, FormsModule],
  templateUrl: './serenity-history-modal.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './serenity-history-modal.component.scss'],
})
export class SerenityHistoryModalComponent {
  @Input({ required: true }) vm!: ReportExportState;
}
