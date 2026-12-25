import { Injectable, signal } from '@angular/core';

/** Borrado que espera la confirmación del usuario. */
export interface PendingDeletion {
  title: string;
  message: string;
  run: () => Promise<void>;
}

/** Pregunta antes de borrar un paso o una evidencia: no se puede deshacer y en el celular es fácil tocar la papelera sin querer. */
@Injectable()
export class DeletionStore {
  readonly pending = signal<PendingDeletion | null>(null);

  ask(deletion: PendingDeletion): void {
    this.pending.set(deletion);
  }

  cancel(): void {
    this.pending.set(null);
  }

  async confirm(): Promise<void> {
    const deletion = this.pending();
    this.pending.set(null);
    await deletion?.run();
  }
}
