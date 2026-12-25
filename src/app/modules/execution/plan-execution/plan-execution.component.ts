import { DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { ToastService } from '@core/services/toast.service';
import { ConfirmationModalComponent } from '@shared/components/confirmation-modal/confirmation-modal.component';
import { DataEditorComponent } from '@shared/components/data-editor/data-editor.component';
import { EvidenceManagerComponent } from '@shared/components/evidence-manager/evidence-manager.component';
import { ImageEditorComponent } from '@shared/components/image-editor/image-editor.component';
import { BackdropDirective } from '@shared/directives/backdrop.directive';
import { TestCasesTabComponent } from './cases/test-cases-tab.component';
import { PlanSyncModalComponent } from './modals/plan-sync-modal.component';
import { ScenarioDetailsModalComponent } from './modals/scenario-details-modal.component';
import { SerenityHistoryModalComponent } from './modals/serenity-history-modal.component';
import { CaseEditingStore } from './state/case-editing.store';
import { CaseListStore } from './state/case-list.store';
import { DeletionStore } from './state/deletion.store';
import { EvidenceStore } from './state/evidence.store';
import { ExecutionLoader, ExecutionTarget } from './state/execution-loader';
import { ExecutionStore } from './state/execution.store';
import { HuSnapshotStore } from './state/hu-snapshot.store';
import { PlanSyncStore } from './state/plan-sync.store';
import { ReportAttachStore } from './state/report-attach.store';
import { SerenityHistoryStore } from './state/serenity-history.store';
import { SummaryTabComponent } from './summary/summary-tab.component';

/** Ejecución de un plan: escenarios con sus pasos y evidencias, resumen, reportes y sincronización. */
@Component({
  selector: 'app-plan-execution',
  imports: [
    BackdropDirective,
    DecimalPipe,
    FormsModule,
    ImageEditorComponent,
    DataEditorComponent,
    ConfirmationModalComponent,
    EvidenceManagerComponent,
    TestCasesTabComponent,
    SummaryTabComponent,
    ScenarioDetailsModalComponent,
    PlanSyncModalComponent,
    SerenityHistoryModalComponent,
  ],
  providers: [
    ExecutionStore,
    HuSnapshotStore,
    ExecutionLoader,
    CaseListStore,
    DeletionStore,
    CaseEditingStore,
    EvidenceStore,
    SerenityHistoryStore,
    ReportAttachStore,
    PlanSyncStore,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './plan-execution.component.html',
  styleUrls: ['./styles/shared.scss', './plan-execution.component.scss'],
  host: {
    '(document:click)': 'list.closeMenu()',
    '(document:keydown.escape)': 'list.closeMenu()',
    '(window:resize)': 'list.closeMenu()',
    '(window:scroll)': 'list.closeMenu()',
  },
})
export class PlanExecutionComponent implements OnInit {
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  readonly exec = inject(ExecutionStore);
  readonly loader = inject(ExecutionLoader);
  readonly list = inject(CaseListStore);
  readonly editing = inject(CaseEditingStore);
  readonly deletion = inject(DeletionStore);
  readonly evidence = inject(EvidenceStore);
  readonly history = inject(SerenityHistoryStore);
  readonly attach = inject(ReportAttachStore);
  readonly sync = inject(PlanSyncStore);

  readonly activeTab = signal<'test-cases' | 'summary'>('test-cases');
  /** Test Plan de Azure que trae el Agente de QA: abre la carga de evidencias ya llena. */
  readonly evidencePlanId = signal('');

  async ngOnInit(): Promise<void> {
    const target: ExecutionTarget = this.router.getCurrentNavigation()?.extras.state || history.state || {};
    this.evidencePlanId.set(target.evidencePlanId || '');
    if (await this.loader.load(target)) return;
    this.toast.warning('No se encontró la HU seleccionada');
    this.goBack();
  }

  goBack(): void {
    this.exec.rememberContext();
    if (this.exec.origin() === 'manual-execution') {
      this.router.navigate(['/manual-execution']);
      return;
    }
    this.router.navigate(['/viewer/test-runs'], {
      state: {
        hu: this.exec.hu(),
        testPlanId: this.exec.testPlanId(),
        testPlanTitle: this.exec.testPlanTitle(),
      },
    });
  }
}
