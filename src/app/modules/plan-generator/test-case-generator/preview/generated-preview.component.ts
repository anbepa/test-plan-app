import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { CaseGenerationStore, GeneratedHu } from '../state/case-generation.store';

/** Previsualización de la HU generada: alcance, acciones y tabla de casos. */
@Component({
  selector: 'app-generated-preview',
  templateUrl: './generated-preview.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './generated-preview.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GeneratedPreviewComponent {
  protected readonly generation = inject(CaseGenerationStore);

  readonly hu = input.required<GeneratedHu>();
  /** HUs guardadas que aún no se añaden al plan. */
  readonly savedHus = input(0);
  readonly saved = output<void>();
  readonly confirmed = output<void>();

  protected readonly isScopeOpen = signal(true);

  protected toggleScope(): void {
    this.isScopeOpen.update((isOpen) => !isOpen);
  }
}
