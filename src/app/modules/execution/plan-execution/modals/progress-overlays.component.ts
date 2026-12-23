import { Component, Input } from '@angular/core';
import { ReportExportState } from '../state/report-export.state';

/** Avisos de carga y de generación de reportes. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-progress-overlays',
  standalone: true,
  templateUrl: './progress-overlays.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './progress-overlays.component.scss'],
})
export class ProgressOverlaysComponent {
  @Input({ required: true }) vm!: ReportExportState;
}
