import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, NavigationEnd, Router, RouterLink } from '@angular/router';
import { ToastService } from '@core/services/toast.service';
import { ConfirmationModalComponent } from '@shared/components/confirmation-modal/confirmation-modal.component';
import { filter } from 'rxjs';
import {
  capitalizeWords,
  formatDate,
  formatDateTime,
  mainSprint,
  stepsCount,
  testCaseCount,
  userStoriesCount,
} from './plan-list.utils';
import { PlanDetailStore } from './state/plan-detail.store';
import { PlanHusStore } from './state/plan-hus.store';
import { PlanListStore } from './state/plan-list.store';
import { PlanSectionsStore } from './state/plan-sections.store';

/** Planes de prueba: lista con filtros y detalle del plan abierto con sus historias de usuario. */
@Component({
  selector: 'app-test-plan-viewer',
  imports: [FormsModule, RouterLink, ConfirmationModalComponent],
  providers: [PlanListStore, PlanSectionsStore, PlanHusStore, PlanDetailStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './test-plan-viewer.component.html',
  styleUrls: [
    './styles/header-filters.scss',
    './styles/plans-table.scss',
    './styles/hu-table-detail.scss',
    './styles/states-buttons.scss',
    './styles/responsive.scss',
    './styles/pagination-empty.scss',
    './styles/mobile.scss',
  ],
})
export class TestPlanViewerComponent implements OnInit {
  readonly list = inject(PlanListStore);
  readonly plan = inject(PlanSectionsStore);
  readonly hus = inject(PlanHusStore);
  readonly detail = inject(PlanDetailStore);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly toastService = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly mainSprint = mainSprint;
  protected readonly userStoriesCount = userStoriesCount;
  protected readonly testCaseCount = testCaseCount;
  protected readonly stepsCount = stepsCount;
  protected readonly formatDate = formatDate;
  protected readonly formatDateTime = formatDateTime;
  protected readonly capitalizeWords = capitalizeWords;

  async ngOnInit(): Promise<void> {
    // Con ?id= se abre el detalle directo: la lista de planes se carga por detrás
    // en lugar de esperar a que termine antes de pedir el plan.
    const initialId = this.route.snapshot.queryParamMap.get('id');
    if (initialId) {
      void this.list.loadTestPlans(false);
      await this.detail.selectTestPlan({ id: initialId });
    } else {
      await this.list.loadTestPlans();
    }

    this.route.queryParams
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => this.detail.openFromUrl(params['id']));

    // Al volver a esta ruta (ej: después de agregar una HU desde el generador) se recarga el plan
    // abierto. La pequeña espera deja terminar de dibujar la pantalla.
    this.router.events
      .pipe(
        filter((event) => event instanceof NavigationEnd),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => setTimeout(() => void this.detail.reload(), 100));
  }

  goToCurrentDetail(): void {
    const id = this.list.selectedTestPlan()?.id;
    if (id) this.router.navigate(['/viewer'], { queryParams: { id } });
  }

  openGeneralSectionsView(): void {
    this.openPlanScreen('/viewer/general-sections', { state: { testPlanTitle: this.plan.title() } });
  }

  openRiskStrategyView(): void {
    this.openPlanScreen('/viewer/risk-strategy', { state: { testPlanTitle: this.plan.title() } });
  }

  openPreview(): void {
    this.openPlanScreen('/preview');
  }

  private openPlanScreen(path: string, extras?: { state: { testPlanTitle: string } }): void {
    const id = this.list.selectedTestPlan()?.id;
    if (!id) {
      this.toastService.warning('No hay un plan de pruebas seleccionado.');
      return;
    }
    if (extras) this.router.navigate([path, id], extras);
    else this.router.navigate([path, id]);
  }
}
