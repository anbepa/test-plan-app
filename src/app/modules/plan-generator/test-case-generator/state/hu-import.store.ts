import { Injectable, inject, signal } from '@angular/core';
import { ToastService } from '@core/services/toast.service';
import { AzureDevOpsImportedUserStory } from '@domain/models/azure-devops.model';
import { AzureDevOpsIntegrationService } from '@infrastructure/driven-adapters/integrations/azure-devops-integration.service';
import { describeError } from '@shared/utils/error-message';
import { finalize } from 'rxjs/operators';
import { CodeTargetStore } from './code-target.store';
import { CriteriaStore } from './criteria.store';
import { GeneratorDom } from './generator-dom';
import { HuFormStore } from './hu-form.store';
import { StepPanelsStore } from './step-panels.store';

/** Importación de la HU desde Azure DevOps. */
@Injectable()
export class HuImportStore {
  private readonly azure = inject(AzureDevOpsIntegrationService);
  private readonly toast = inject(ToastService);
  private readonly dom = inject(GeneratorDom);
  private readonly form = inject(HuFormStore);
  private readonly criteria = inject(CriteriaStore);
  private readonly target = inject(CodeTargetStore);
  private readonly panels = inject(StepPanelsStore);

  readonly isImporting = signal(false);
  readonly error = signal<string | null>(null);
  /** La célula de la HU no está en la lista del usuario. */
  readonly cellWarning = signal<string | null>(null);

  import(): void {
    this.reset();
    const workItemId = this.form.workItemId();
    if (!workItemId) {
      this.error.set('Ingresa un ID de HU válido (número entero positivo).');
      return;
    }
    this.isImporting.set(true);
    // El código de la HU se busca en paralelo: no se espera a que llegue de Azure.
    this.target.resetForNewHu();
    this.form.huId.set(String(workItemId));
    this.target.searchChanges();
    this.azure
      .importUserStory(workItemId)
      .pipe(finalize(() => this.isImporting.set(false)))
      .subscribe({
        next: (story) => this.fill(story),
        error: (error: unknown) => {
          const message = describeError(
            error,
            'No fue posible importar la HU desde Azure DevOps. Verifica la conexión e intenta nuevamente.',
          );
          this.error.set(message);
          this.toast.error(message);
        },
      });
  }

  reset(): void {
    this.error.set(null);
    this.cellWarning.set(null);
  }

  private fill(story: AzureDevOpsImportedUserStory): void {
    const previousCriteria = this.form.acceptanceCriteria().trim();
    this.form.huId.set(String(story.id));
    this.form.title.set(story.title || '');
    this.form.sprint.set(story.sprint || '');
    this.form.description.set(story.description || '');
    this.form.acceptanceCriteria.set(story.acceptanceCriteria || '');
    this.fillCell(story.nodeName?.trim() || '');
    if (previousCriteria && previousCriteria !== this.form.acceptanceCriteria().trim()) {
      this.panels.notify(
        'criteria',
        `Se reemplazaron los criterios por los de la HU ${story.id} importada desde Azure.`,
      );
    }
    this.criteria.isEditing.set(this.criteria.isEmpty());
    void this.criteria.normalize();
    this.toast.success(`HU ${story.id} importada correctamente desde Azure DevOps.`);
    // Importada la HU, su paso se resume para dejar a la vista lo que falta.
    this.panels.fold('hu');
    this.dom.growFields();
  }

  /** En Azure la célula viene sola ("PAGOS") o al final del nombre del equipo ("EQU0903 - PAGOS"). */
  private fillCell(nodeName: string): void {
    if (!nodeName) return;
    const node = nodeName.toLowerCase();
    const cells = this.form.cellOptions().map((cell) => ({ cell, name: cell.trim().toLowerCase() }));
    const match = cells.find(({ name }) => name === node) ?? cells.find(({ name }) => node.endsWith(name));
    if (match) {
      this.form.chooseCell(match.cell);
      return;
    }
    this.cellWarning.set(
      `No se encontró coincidencia para "${nodeName}" en el selector de Nombre Célula. Selecciónala manualmente.`,
    );
  }
}
