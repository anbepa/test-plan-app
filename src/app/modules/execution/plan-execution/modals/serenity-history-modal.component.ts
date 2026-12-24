import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { formatDateTime, timeAgo } from '@shared/utils/date-time';
import { ReportAttachStore } from '../state/report-attach.store';
import { SerenityHistoryStore } from '../state/serenity-history.store';

/** Último reporte Serenity y su publicación en Azure DevOps. */
@Component({
  selector: 'app-serenity-history-modal',
  imports: [BackdropDirective, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './serenity-history-modal.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './serenity-history-modal.component.scss'],
})
export class SerenityHistoryModalComponent {
  protected readonly history = inject(SerenityHistoryStore);
  protected readonly attach = inject(ReportAttachStore);
  protected readonly formatDateTime = formatDateTime;
  protected readonly timeAgo = timeAgo;
  protected readonly statusLabel: Record<string, string> = {
    pending: 'Generando...',
    completed: 'Completado',
    error: 'Error',
  };
}
