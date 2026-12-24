import { NgClass } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { SyncChange } from '@domain/usecases/settings-sync/execution-plan-sync';
import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { ExecutionStore } from '../state/execution.store';
import { PlanSyncStore } from '../state/plan-sync.store';

/** Compara la ejecución con el plan y aplica los cambios elegidos. */
@Component({
  selector: 'app-plan-sync-modal',
  imports: [BackdropDirective, NgClass, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './plan-sync-modal.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss'],
})
export class PlanSyncModalComponent {
  protected readonly exec = inject(ExecutionStore);
  protected readonly sync = inject(PlanSyncStore);

  protected fieldLabels(change: SyncChange): string {
    return change.fields.map((field) => field.label).join(', ');
  }
}
