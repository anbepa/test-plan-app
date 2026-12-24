import { DatePipe, NgClass, NgTemplateOutlet, SlicePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { WorkItemChangeGroup } from '@domain/models/code-agent.model';
import { BranchPickerStore } from '../state/branch-picker.store';
import { CodeExplorerStore } from '../state/code-explorer.store';
import { CodeTargetStore } from '../state/code-target.store';
import { ExtraBranchesStore } from '../state/extra-branches.store';
import { FlowStepsStore } from '../state/flow-steps.store';
import { isPatError } from '../state/generator.types';
import { HuChangesStore } from '../state/hu-changes.store';
import { HuFormStore } from '../state/hu-form.store';
import { StepPanelsStore } from '../state/step-panels.store';
import { CodeTargetPickerComponent } from './code-target-picker.component';
import { FlowStepHeaderComponent } from './flow-step-header.component';

/** Paso del código de la HU: cambios encontrados en GitHub y ramas agregadas. */
@Component({
  selector: 'app-code-step',
  imports: [
    NgClass,
    NgTemplateOutlet,
    DatePipe,
    SlicePipe,
    RouterLink,
    FlowStepHeaderComponent,
    CodeTargetPickerComponent,
  ],
  templateUrl: './code-step.component.html',
  styleUrls: ['../styles/child-host.scss', '../styles/shared.scss', './code-step.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CodeStepComponent {
  protected readonly form = inject(HuFormStore);
  protected readonly target = inject(CodeTargetStore);
  protected readonly changes = inject(HuChangesStore);
  protected readonly picker = inject(BranchPickerStore);
  protected readonly extras = inject(ExtraBranchesStore);
  protected readonly explorer = inject(CodeExplorerStore);
  protected readonly flow = inject(FlowStepsStore);
  protected readonly panels = inject(StepPanelsStore);
  protected readonly isPatError = isPatError;

  /** De dónde salen los cambios del grupo. */
  protected origin({ prs, kind, commits }: WorkItemChangeGroup): string {
    if (prs.length) return `PR ${prs.map((pr) => pr.id).join(', ')}`;
    return kind === 'branch' ? 'commits sin PR' : `${commits.length} commit(s)`;
  }
}
