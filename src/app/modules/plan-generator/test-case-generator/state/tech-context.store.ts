import { Injectable, computed, inject, signal } from '@angular/core';
import { CriterionCodeStatus } from '@domain/models/code-agent.model';
import { CoverageRow, coverageRows, withCoverageStatus } from './coverage';
import { CriteriaStore } from './criteria.store';
import { GeneratorDom } from './generator-dom';
import { HuFormStore } from './hu-form.store';
import { StepPanelsStore } from './step-panels.store';

/** Lo que el agente encontró en el código: resumen técnico y cobertura de cada criterio. */
@Injectable()
export class TechContextStore {
  private readonly form = inject(HuFormStore);
  private readonly criteria = inject(CriteriaStore);
  private readonly panels = inject(StepPanelsStore);
  private readonly dom = inject(GeneratorDom);

  readonly text = signal('');
  readonly files = signal<string[]>([]);
  readonly log = signal<string[]>([]);
  readonly error = signal<string | null>(null);
  readonly isEditing = signal(false);
  /** Aumenta cada vez que se descarta: el agente vuelve a explorar. */
  readonly discards = signal(0);

  readonly isEmpty = computed(() => !this.text().trim());
  private readonly basis = computed(() => `${this.form.description().trim()}\n${this.criteria.effective().trim()}`);
  /** Criterios y descripción con los que se exploró. */
  private readonly exploredBasis = signal('');
  readonly isStale = computed(() => !this.isEmpty() && !!this.exploredBasis() && this.exploredBasis() !== this.basis());

  // ── Cobertura de los criterios ──

  readonly rows = computed<CoverageRow[]>(() => coverageRows(this.text()));
  /** Estado que se muestra en la tabla; `null` los muestra todos. */
  readonly filter = signal<CriterionCodeStatus | null>(null);
  readonly visibleRows = computed(() => this.rows().filter((row) => !this.filter() || row.status === this.filter()));

  toggleFilter(status: CriterionCodeStatus): void {
    this.filter.update((current) => (current === status ? null : status));
  }

  /** Corrige el estado de un criterio: el cambio va al texto que se envía a la generación. */
  setStatus(id: string, status: CriterionCodeStatus): void {
    this.text.update((text) => withCoverageStatus(text, id, status));
  }

  edit(): void {
    this.isEditing.set(true);
    this.dom.editField('tcCodeContext');
  }

  save(text: string, files: string[]): void {
    this.text.set(text);
    this.files.set(files);
    this.exploredBasis.set(this.basis());
    this.isEditing.set(false);
    this.filter.set(null);
  }

  /** `reason`: por qué se descarta, para explicarlo en el paso. */
  discard(reason?: string): void {
    if (reason && !this.isEmpty()) {
      this.panels.notify(
        'context',
        `Se descartó el contexto técnico porque ${reason}. Se vuelve a explorar automáticamente.`,
      );
    }
    this.exploredBasis.set('');
    this.text.set('');
    this.files.set([]);
    this.log.set([]);
    this.error.set(null);
    this.discards.update((count) => count + 1);
  }
}
