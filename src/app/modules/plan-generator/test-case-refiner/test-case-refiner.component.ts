import { ChangeDetectionStrategy, Component, OnInit, inject } from '@angular/core';
import { Location } from '@angular/common';
import { Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { ConfirmationModalComponent } from '@shared/components/confirmation-modal/confirmation-modal.component';
import { RefinerCasesState } from './state/refiner-cases.state';

@Component({
  selector: 'app-test-case-refiner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [FormsModule, ConfirmationModalComponent],
  templateUrl: './test-case-refiner.component.html',
  styleUrls: ['./styles/layout.scss', './styles/cases-table.scss', './styles/responsive.scss'],
  host: {
    'document:click': 'closeActionsMenu()',
  },
})
export class TestCaseRefinerComponent extends RefinerCasesState implements OnInit {
  private router = inject(Router);
  private location = inject(Location);

  ngOnInit(): void {
    const navigation = this.router.getCurrentNavigation();
    const state = navigation?.extras?.state || history.state;

    if (state && state['hu']) {
      this.hu = state['hu'];
      this.testPlanId = state['testPlanId'] || '';
      this.editedHuId = this.hu?.id || '';
      this.editedTitle = this.hu?.title || '';
      this.editedDescription = this.hu?.originalInput?.description || '';
      this.editedAcceptanceCriteria = this.hu?.originalInput?.acceptanceCriteria || '';
      this.editedSprint = this.hu?.sprint || '';
      this.editedSelectedTechnique = this.hu?.originalInput?.selectedTechnique || this.hu?.refinementTechnique || '';
      this.editedContext = this.hu?.refinementContext || '';
      this.initializeData();
    } else {
      this.toastService.error('No se encontraron datos para editar');
      this.router.navigate(['/viewer']);
    }
  }

  async save(): Promise<void> {
    const success = await this.saveData();
    if (success) this.toastService.success('Cambios guardados correctamente');
  }

  goToPlansList(): void {
    this.router.navigate(['/viewer']);
  }

  goToPlanDetail(): void {
    if (this.hu && this.testPlanId) {
      this.router.navigate(['/viewer'], {
        queryParams: { id: this.testPlanId },
        state: { updatedHU: this.hu, testPlanId: this.testPlanId },
      });
      return;
    }

    this.location.back();
  }

  goToCurrentPage(): void {
    if (!this.hu) return;

    this.router.navigate(['/refiner'], {
      state: {
        hu: this.hu,
        testPlanId: this.testPlanId,
      },
    });
  }

  goToScenariosTable(): void {
    if (!this.hu) return;

    this.router.navigate(['/viewer/hu-scenarios'], {
      queryParams: {
        huId: this.hu.dbUuid || this.hu.id,
        testPlanId: this.testPlanId,
      },
      state: {
        hu: this.hu,
        testPlanId: this.testPlanId,
      },
    });
  }

  handleMenuEdit(index: number, event: MouseEvent): void {
    event.stopPropagation();
    this.openActionsMenuIndex = null;
    this.openEditTestCase(index);
  }

  handleMenuDelete(index: number, event: MouseEvent): void {
    event.stopPropagation();
    this.openActionsMenuIndex = null;
    this.requestDeleteTestCase(index);
  }

  closeActionsMenu(): void {
    this.openActionsMenuIndex = null;
  }
}
