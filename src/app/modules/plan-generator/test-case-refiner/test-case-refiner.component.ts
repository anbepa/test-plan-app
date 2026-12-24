import { Location } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { ToastService } from '@core/services/toast.service';
import { ConfirmationModalComponent } from '@shared/components/confirmation-modal/confirmation-modal.component';
import { RefinerCasesStore } from './state/refiner-cases.store';
import { RefinerStore } from './state/refiner.store';

/** Editor de los casos de una HU. */
@Component({
  selector: 'app-test-case-refiner',
  imports: [FormsModule, ConfirmationModalComponent],
  providers: [RefinerStore, RefinerCasesStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './test-case-refiner.component.html',
  styleUrls: ['./styles/layout.scss', './styles/cases-table.scss', './styles/responsive.scss'],
})
export class TestCaseRefinerComponent implements OnInit {
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly toast = inject(ToastService);
  readonly refiner = inject(RefinerStore);
  readonly cases = inject(RefinerCasesStore);

  ngOnInit(): void {
    const state = this.router.getCurrentNavigation()?.extras?.state || history.state;
    if (state?.['hu']) {
      void this.refiner.open(state['hu'], state['testPlanId'] || '');
    } else {
      this.toast.error('No se encontraron datos para editar');
      this.goToPlansList();
    }
  }

  goToPlansList(): void {
    this.router.navigate(['/viewer']);
  }

  goToPlanDetail(): void {
    const updatedHU = this.refiner.hu();
    const testPlanId = this.refiner.testPlanId();
    if (updatedHU && testPlanId) {
      this.router.navigate(['/viewer'], { queryParams: { id: testPlanId }, state: { updatedHU, testPlanId } });
    } else {
      this.location.back();
    }
  }

  goToCurrentPage(): void {
    const hu = this.refiner.hu();
    if (hu) this.router.navigate(['/refiner'], { state: { hu, testPlanId: this.refiner.testPlanId() } });
  }

  goToScenariosTable(): void {
    const hu = this.refiner.hu();
    const testPlanId = this.refiner.testPlanId();
    if (!hu) return;
    this.router.navigate(['/viewer/hu-scenarios'], {
      queryParams: { huId: hu.dbUuid || hu.id, testPlanId },
      state: { hu, testPlanId },
    });
  }
}
