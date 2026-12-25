import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  inject,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { GeneralParamsStore } from '../state/general-params.store';

/** Panel de parámetros globales: nombre del plan, repositorio y equipo. */
@Component({
  selector: 'app-general-params-panel',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './general-params-panel.component.html',
  styleUrls: ['./config-panel.scss', './config-table.scss', './general-params-panel.component.scss'],
})
export class GeneralParamsPanelComponent {
  protected readonly params = inject(GeneralParamsStore);
  private readonly injector = inject(Injector);
  private readonly titleInput = viewChild.required<ElementRef<HTMLInputElement>>('titleInput');

  /** Inserta el marcador donde está el cursor y deja el cursor después de él. */
  protected insertToken(token: string): void {
    const input = this.titleInput().nativeElement;
    const value = this.params.planTitleTemplate();
    const start = input.selectionStart ?? value.length;
    const end = input.selectionEnd ?? value.length;
    this.params.planTitleTemplate.set(value.slice(0, start) + token + value.slice(end));
    afterNextRender(
      () => {
        input.focus();
        input.setSelectionRange(start + token.length, start + token.length);
      },
      { injector: this.injector },
    );
  }
}
