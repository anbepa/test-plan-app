import { Injectable, computed, inject, linkedSignal, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ContextSource } from '@domain/models/code-agent.model';
import { CellsConfigService } from '@domain/usecases/settings-sync/cells-config.service';
import { Subject } from 'rxjs';

/** Datos de la HU que escribe el usuario o llegan de Azure DevOps. */
@Injectable()
export class HuFormStore {
  private readonly cells = toSignal(inject(CellsConfigService).cells$, { requireSync: true });

  readonly huId = signal('');
  readonly title = signal('');
  readonly sprint = signal('');
  readonly description = signal('');
  readonly acceptanceCriteria = signal('');

  /** Lista de "Nombre Célula" que cada usuario configura en Configuración. */
  readonly cellOptions = computed(() => (this.cells().length ? this.cells() : CellsConfigService.DEFAULT_CELLS));
  /** Se limpia si la célula elegida ya no está en la lista. */
  readonly cellName = linkedSignal<string[], string>({
    source: this.cellOptions,
    computation: (options, previous) => (previous && options.includes(previous.value) ? previous.value : ''),
  });
  readonly cellChosen$ = new Subject<string>();

  /** Con qué se generan los casos: solo criterios o criterios y código de la HU. */
  readonly source = signal<ContextSource>('criteria');
  readonly usesCode = computed(() => this.source() !== 'criteria');

  /** Aumenta cada vez que el formulario se vacía. */
  readonly restarts = signal(0);

  /** El ID como número entero positivo; `null` si no lo es. */
  readonly workItemId = computed(() => {
    const id = Number(this.huId());
    return Number.isInteger(id) && id > 0 ? id : null;
  });

  chooseCell(name: string): void {
    this.cellName.set(name);
    this.cellChosen$.next(name);
  }

  start(sprint: string, cellName: string): void {
    this.sprint.set(sprint);
    this.cellName.set(this.cellOptions().includes(cellName) ? cellName : '');
  }

  /** Vacía la HU. Se conservan la célula, el sprint y la fuente: suelen ser los mismos en la siguiente. */
  clear(): void {
    this.huId.set('');
    this.title.set('');
    this.description.set('');
    this.acceptanceCriteria.set('');
    this.restarts.update((count) => count + 1);
  }
}
