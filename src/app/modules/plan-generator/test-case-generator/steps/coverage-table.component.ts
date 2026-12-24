import { NgClass } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CriterionCodeStatus } from '@domain/models/code-agent.model';
import { CaseGenerationStore } from '../state/case-generation.store';
import { CodeExplorerStore } from '../state/code-explorer.store';
import { COVERAGE_STATUSES } from '../state/coverage';
import { TechContextStore } from '../state/tech-context.store';

/** Cobertura de los criterios en el código, con estado editable. */
@Component({
  selector: 'app-coverage-table',
  imports: [NgClass, FormsModule],
  templateUrl: './coverage-table.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './coverage-table.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CoverageTableComponent {
  protected readonly context = inject(TechContextStore);
  private readonly explorer = inject(CodeExplorerStore);
  private readonly generation = inject(CaseGenerationStore);

  protected readonly statuses = COVERAGE_STATUSES;
  /** Resumen por estado: cada uno filtra la tabla. */
  protected readonly chips = computed(() =>
    COVERAGE_STATUSES.map((status) => ({
      ...status,
      count: this.context.rows().filter((row) => row.status === status.key).length,
    })).filter(({ count }) => count > 0),
  );
  protected readonly isLocked = computed(() => this.explorer.isExploring() || this.generation.isGenerating());

  protected css(status: CriterionCodeStatus): string {
    return COVERAGE_STATUSES.find(({ key }) => key === status)!.css;
  }
}
