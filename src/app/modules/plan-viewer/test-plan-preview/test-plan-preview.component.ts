import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { DbTestPlanWithRelations } from '@domain/models/database.model';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { TestPlanMapperService } from '@domain/usecases/data/test-plan-mapper.service';
import { GeneralSectionsConfigService } from '@domain/usecases/settings-sync/general-sections-config.service';
import { PlanExportModalComponent } from '@shared/components/plan-export-modal/plan-export-modal.component';
import { logError } from '@shared/utils/log-error';
import { PlanPreview, planPreviewHtml } from './plan-preview-html';

/** Vista previa del plan como documento, con la opción de exportarlo. */
@Component({
  selector: 'app-test-plan-preview',
  imports: [PlanExportModalComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './test-plan-preview.component.html',
  styleUrls: ['./test-plan-preview.component.scss'],
})
export class TestPlanPreviewComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private readonly router = inject(Router);
  private readonly databaseService = inject(DatabaseService);
  private readonly mapper = inject(TestPlanMapperService);
  private readonly generalSectionsConfig = inject(GeneralSectionsConfigService);

  private testPlanId: string | null = null;
  protected readonly preview = signal<PlanPreview | null>(null);
  protected readonly previewHtml = computed(() => {
    const preview = this.preview();
    return preview ? planPreviewHtml(preview) : '';
  });
  protected readonly isLoading = signal(true);
  protected readonly errorMessage = signal('');
  protected readonly showExportModal = signal(false);

  ngOnInit(): void {
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      this.testPlanId = params.get('id');
      if (this.testPlanId) {
        void this.loadTestPlan(this.testPlanId);
      } else {
        this.errorMessage.set('ID de plan de pruebas no válido.');
        this.isLoading.set(false);
      }
    });
  }

  private async loadTestPlan(id: string): Promise<void> {
    // Muestra al instante la última versión cargada del plan y la actualiza por detrás.
    const cached = this.databaseService.getCachedTestPlan(id);
    if (cached) await this.show(cached);
    this.isLoading.set(!cached);
    try {
      const plan = await this.databaseService.getTestPlanById(id);
      if (plan) await this.show(plan);
      else this.errorMessage.set('Plan de pruebas no encontrado.');
    } catch (error) {
      logError('Error al cargar el plan', error);
      this.errorMessage.set('Error al cargar el plan de pruebas.');
    } finally {
      this.isLoading.set(false);
    }
  }

  private async show(plan: DbTestPlanWithRelations): Promise<void> {
    // Repositorio y equipo: los de Configuración; si están vacíos, los del plan.
    const config = await this.generalSectionsConfig.ready();
    this.preview.set({
      plan,
      huList: this.mapper.mapDbTestPlanToHUList(plan),
      repositoryLink: config.repositoryLink || plan.repository_link || '',
      teamContent: config.teamContent || plan.team || '',
    });
  }

  goToPlansList(): void {
    this.router.navigate(['/viewer']);
  }

  goToPlanDetail(): void {
    if (this.testPlanId) this.router.navigate(['/viewer'], { queryParams: { id: this.testPlanId } });
    else this.goToPlansList();
  }

  goToCurrentPage(): void {
    if (this.testPlanId) this.router.navigate(['/preview', this.testPlanId]);
  }
}
