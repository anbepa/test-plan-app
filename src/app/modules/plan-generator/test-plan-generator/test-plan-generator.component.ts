import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { ToastService } from '@core/services/toast.service';
import { HUData } from '@domain/models/hu-data.model';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { describeError } from '@shared/utils/error-message';
import { logError, logWarning } from '@shared/utils/log-error';
import { TestCaseGeneratorComponent } from '../test-case-generator/test-case-generator.component';
import { ExistingPlanState, PlanDraftStore } from './state/plan-draft.store';

/** Tiempo para leer el aviso de que el plan se guardó antes de ir a la lista. */
const GO_TO_PLANS_MS = 2000;

/** Genera las HUs de un plan nuevo o las añade a uno existente. */
@Component({
  selector: 'app-test-plan-generator',
  imports: [TestCaseGeneratorComponent],
  providers: [PlanDraftStore],
  templateUrl: './test-plan-generator.component.html',
  styleUrl: './test-plan-generator.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TestPlanGeneratorComponent {
  private readonly router = inject(Router);
  private readonly database = inject(DatabaseService);
  private readonly toast = inject(ToastService);
  protected readonly plan = inject(PlanDraftStore);

  protected readonly showsGenerator = signal(true);

  constructor() {
    const state = this.router.getCurrentNavigation()?.extras.state ?? history.state;
    this.plan.open(state?.['appendToTestPlanId'] ? (state as ExistingPlanState) : undefined);
  }

  protected goToPlansList(): void {
    void this.router.navigate(['/viewer']);
  }

  protected goToPlanDetail(): void {
    void this.router.navigate(['/viewer'], { queryParams: { id: this.plan.planId() } });
  }

  /** La HU queda en el navegador hasta que se confirme el plan. */
  protected keep(hu: HUData): void {
    this.plan.add(hu);
    const pending = this.plan.pendingHus();
    this.toast.success(
      `HU "${hu.title}" guardada temporalmente (${pending} HU${pending === 1 ? '' : 's'} sin añadir al plan)`,
      4000,
    );
  }

  /** Guarda el plan con la HU recién generada (si la hay) y las que estaban pendientes. */
  protected async addToPlan(hu: HUData | null): Promise<void> {
    if (hu) this.plan.add(hu);
    const total = this.plan.totalHus();
    if (!this.database.isReady()) {
      logWarning('[DB] Base de datos no configurada, solo guardado local');
      this.toast.success(`Plan de pruebas creado localmente con ${total} Historia${total > 1 ? 's' : ''} de Usuario`);
      this.showsGenerator.set(false);
      return;
    }
    const toastId = this.toast.loading('Guardando plan de pruebas en la base de datos...');
    try {
      await this.plan.save();
    } catch (error) {
      // Las HUs siguen en memoria: el formulario permite confirmar de nuevo.
      logError('[DB] Error guardando en BD', error);
      const message = `No se pudo guardar en BD: ${describeError(error, 'Error desconocido')}`;
      this.toast.update(toastId, { type: 'error', message, duration: 6000 });
      return;
    }
    const message = `✅ "${this.plan.draft().title || 'Plan de Pruebas'}" guardado con ${total} HU(s)`;
    this.toast.update(toastId, { type: 'success', message, duration: 4500 });
    this.showsGenerator.set(false);
    setTimeout(() => this.goToPlansList(), GO_TO_PLANS_MS);
  }

  /** En un plan nuevo el formulario queda listo para otra HU; en uno existente se vuelve al plan. */
  protected async leave({ huSaved }: { huSaved: boolean }): Promise<void> {
    if (!this.plan.planId()) return;
    if (huSaved) await this.addToPlan(null);
    else if (this.plan.pendingHus()) {
      this.toast.info('Tienes HUs guardadas sin añadir al plan. Confírmalas para no perderlas.', 5000);
    } else this.goToPlanDetail();
  }
}
