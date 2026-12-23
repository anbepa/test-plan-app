import { Component, Input } from '@angular/core';
import { NgClass } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { CodeContextState } from '../state/code-context.state';

/** Cobertura de los criterios en el código, con estado editable. El estado vive en la pantalla (`vm`). */
@Component({
  selector: 'app-coverage-table',
  standalone: true,
  imports: [NgClass, FormsModule],
  templateUrl: './coverage-table.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './coverage-table.component.scss'],
})
export class CoverageTableComponent {
  @Input({ required: true }) vm!: CodeContextState;
}
