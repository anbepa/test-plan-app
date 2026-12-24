import { PLAN_SECTION_DEFAULTS, TestPlanCreationService, TestPlanDraft } from '@domain/usecases/plan/test-plan-creation.service';
import { Component, ChangeDetectorRef, inject, OnInit } from '@angular/core';
import { Router } from '@angular/router';
import { HUData, GenerationMode } from '@domain/models/hu-data.model';
import { LocalStorageService, TestPlanState } from '@core/services/local-storage.service';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { ToastService } from '@core/services/toast.service';
import { TestCaseGeneratorComponent } from '../test-case-generator/test-case-generator.component';
import { GeneralSectionsConfigService } from '@domain/usecases/settings-sync/general-sections-config.service';
import { logError, logWarning } from '@shared/utils/log-error';

@Component({
  selector: 'app-test-plan-generator',
  templateUrl: './test-plan-generator.component.html',
  styleUrls: ['./test-plan-generator.component.scss'],
  standalone: true,
  imports: [TestCaseGeneratorComponent],
})
export class TestPlanGeneratorComponent implements OnInit {
  localStorageService = inject(LocalStorageService);
  private databaseService = inject(DatabaseService);
  private router = inject(Router);
  private planCreation = inject(TestPlanCreationService);
  private cdr = inject(ChangeDetectorRef);
  private toastService = inject(ToastService);
  private generalSectionsConfigService = inject(GeneralSectionsConfigService);

  currentGenerationMode: GenerationMode | null = null;
  showTestCaseGenerator: boolean = false;

  /** HUs nuevas que todavía no están en el plan guardado. */
  savedUserStoryIds: string[] = [];
  huList: HUData[] = [];

  testPlanTitle: string = '';
  repositoryLink: string = '';
  outOfScopeContent: string = PLAN_SECTION_DEFAULTS.outOfScope;
  strategyContent: string = PLAN_SECTION_DEFAULTS.strategy;
  limitationsContent: string = PLAN_SECTION_DEFAULTS.limitations;
  assumptionsContent: string = PLAN_SECTION_DEFAULTS.assumptions;
  teamContent: string = '';

  cellName: string = '';

  existingTestPlanId: string | null = null;
  isAppendMode: boolean = false;
  generatorInitialSprint: string = '';
  generatorInitialCellName: string = '';

  ngOnInit(): void {
    this.applyGeneralSectionsDefaults();
    this.loadNavigationContext();
    this.selectInitialMode('text');
  }

  private applyGeneralSectionsDefaults(): void {
    const config = this.generalSectionsConfigService.getConfig();
    this.repositoryLink = config.repositoryLink;
    this.teamContent = config.teamContent;
    // Los parámetros vienen de la BD: al terminar la carga se actualizan si el
    // usuario no los cambió en este plan.
    this.generalSectionsConfigService.ready().then((loaded) => {
      if (this.repositoryLink === config.repositoryLink) this.repositoryLink = loaded.repositoryLink;
      if (this.teamContent === config.teamContent) this.teamContent = loaded.teamContent;
      // Si ya hay HUs, el nombre se recalcula con la plantilla guardada en la BD.
      if (this.huList.length > 0) this.updateTestPlanTitle();
    });
  }

  goToPlansList(): void {
    this.router.navigate(['/viewer']);
  }

  goToPlanDetail(): void {
    if (this.existingTestPlanId) {
      this.router.navigate(['/viewer'], { queryParams: { id: this.existingTestPlanId } });
      return;
    }

    this.router.navigate(['/viewer']);
  }

  goToCurrentPage(): void {
    if (!this.isAppendMode) {
      this.router.navigate(['/generator']);
      return;
    }

    this.router.navigate(['/generator'], {
      state: {
        appendToTestPlanId: this.existingTestPlanId,
        testPlanTitle: this.testPlanTitle,
        repositoryLink: this.repositoryLink,
        outOfScopeContent: this.outOfScopeContent,
        strategyContent: this.strategyContent,
        limitationsContent: this.limitationsContent,
        assumptionsContent: this.assumptionsContent,
        teamContent: this.teamContent,
        cellName: this.cellName,
        huList: this.huList,
        initialSprint: this.generatorInitialSprint,
      },
    });
  }

  private loadNavigationContext(): void {
    const navigation = this.router.getCurrentNavigation();
    const state = navigation?.extras?.state || history.state;

    if (!state?.['appendToTestPlanId']) {
      return;
    }

    this.isAppendMode = true;
    this.existingTestPlanId = state['appendToTestPlanId'];
    this.testPlanTitle = state['testPlanTitle'] || this.testPlanTitle;
    this.repositoryLink = state['repositoryLink'] || this.repositoryLink;
    this.outOfScopeContent = state['outOfScopeContent'] || this.outOfScopeContent;
    this.strategyContent = state['strategyContent'] || this.strategyContent;
    this.limitationsContent = state['limitationsContent'] || this.limitationsContent;
    this.assumptionsContent = state['assumptionsContent'] || this.assumptionsContent;
    this.teamContent = state['teamContent'] || this.teamContent;
    this.cellName = state['cellName'] || this.cellName;
    this.generatorInitialCellName = this.cellName;
    this.huList = Array.isArray(state['huList']) ? state['huList'] : [];
    this.generatorInitialSprint = state['initialSprint'] || this.huList[this.huList.length - 1]?.sprint || '';
  }

  private saveCurrentState(): void {
    const state: TestPlanState = {
      testPlanTitle: this.testPlanTitle,
      huList: this.huList,
      repositoryLink: this.repositoryLink,
      outOfScopeContent: this.outOfScopeContent,
      strategyContent: this.strategyContent,
      limitationsContent: this.limitationsContent,
      assumptionsContent: this.assumptionsContent,
      teamContent: this.teamContent,
      lastUpdated: new Date().toISOString(),
    };

    this.localStorageService.autoSaveTestPlanState(state);
  }

  private async saveTestPlanToDatabase(): Promise<string | null> {
    try {
      return await this.planCreation.create(this.planDraft());
    } catch (error) {
      logError('[DB] Error en saveTestPlanToDatabase', error);
      throw error;
    }
  }

  /** Contenido actual del plan para guardarlo. */
  private planDraft(): TestPlanDraft {
    return {
      title: this.testPlanTitle,
      cellName: this.cellName,
      repositoryLink: this.repositoryLink,
      outOfScope: this.outOfScopeContent,
      strategy: this.strategyContent,
      limitations: this.limitationsContent,
      assumptions: this.assumptionsContent,
      team: this.teamContent,
      userStories: this.huList,
    };
  }

  selectInitialMode(mode: GenerationMode): void {
    if (mode !== 'text') {
      return;
    }
    this.currentGenerationMode = mode;
    this.showTestCaseGenerator = true;
    this.cdr.detectChanges();
  }

  private resetActiveGeneratorsAndGoToSelection(): void {
    this.currentGenerationMode = null;
    this.showTestCaseGenerator = false;
    this.cdr.detectChanges();
  }

  async onHuGeneratedFromChild(huData: HUData) {
    const hasCurrentHu = !!huData?.id && !!huData?.originalInput;

    if (hasCurrentHu) {
      this.huList.push(huData);
      this.savedUserStoryIds.push(huData.id);
    }

    if (!this.isAppendMode || !this.testPlanTitle) {
      this.updateTestPlanTitle();
    }
    this.saveCurrentState();

    if (this.databaseService.isReady()) {
      // Mostrar toast de carga
      const loadingToastId = this.toastService.loading('Guardando plan de pruebas en la base de datos...');

      try {
        const testPlanId =
          this.isAppendMode && this.existingTestPlanId
            ? await this.saveExistingTestPlanToDatabase()
            : await this.saveTestPlanToDatabase();

        if (testPlanId) {
          this.savedUserStoryIds = [];
          // Actualizar toast de loading a éxito
          const planTitle = this.testPlanTitle || 'Plan de Pruebas';
          this.toastService.update(loadingToastId, {
            type: 'success',
            message: `✅ "${planTitle}" guardado con ${this.huList.length} HU(s)`,
            duration: 4500,
          });

          // Redirigir a la lista general de planes de prueba después de 2 segundos
          setTimeout(() => {
            this.router.navigate(['/viewer']);
          }, 2000);
        } else {
          throw new Error('No se recibió ID del plan guardado');
        }
      } catch (error) {
        logError('[DB] Error guardando en BD', error);

        let errorMessage = 'Error desconocido';
        if (error instanceof Error) {
          errorMessage = error.message;
        } else if (typeof error === 'object' && error !== null) {
          const supabaseError = error as any;
          errorMessage =
            supabaseError.message || supabaseError.error_description || supabaseError.hint || JSON.stringify(error);
        } else if (typeof error === 'string') {
          errorMessage = error;
        }

        // Actualizar toast de loading a error
        this.toastService.update(loadingToastId, {
          type: 'error',
          message: `No se pudo guardar en BD: ${errorMessage}`,
          duration: 6000,
        });
        // Las HUs siguen en memoria: se vuelve al formulario para poder confirmar de nuevo.
        this.selectInitialMode('text');
        return;
      }
    } else {
      logWarning('[DB] Base de datos no configurada, solo guardado local');
      this.toastService.success(
        `Plan de pruebas creado localmente con ${this.huList.length} Historia${this.huList.length > 1 ? 's' : ''} de Usuario`,
      );
    }

    this.resetActiveGeneratorsAndGoToSelection();
  }

  /**
   * Maneja el evento cuando una HU es guardada individualmente desde el hijo
   * Recibe el HUData completo y lo agrega a la lista local
   * TODO: Implementar guardado en base de datos cuando esté lista la migración
   */
  onHuSavedFromChild(huData: HUData) {
    // Agregar la HU a la lista local
    this.huList.push(huData);

    // Incrementar contador de HUs guardadas individualmente
    this.savedUserStoryIds.push(huData.id);

    // Actualizar título
    if (!this.isAppendMode || !this.testPlanTitle) {
      this.updateTestPlanTitle();
    }
    this.saveCurrentState(); // Guardar en localStorage

    // Mostrar toast de éxito
    this.toastService.success(
      `HU "${huData.title}" guardada temporalmente (${this.savedUserStoryIds.length} HU${this.savedUserStoryIds.length === 1 ? '' : 's'} sin añadir al plan)`,
      4000,
    );
  }

  async onGenerationCancelledFromChild({ huSaved }: { huSaved: boolean }): Promise<void> {
    if (this.isAppendMode && this.existingTestPlanId) {
      // Salir de esta pantalla pierde lo que solo está en memoria.
      if (huSaved) {
        await this.onHuGeneratedFromChild({} as HUData);
        return;
      }
      if (this.savedUserStoryIds.length) {
        this.toastService.info('Tienes HUs guardadas sin añadir al plan. Confírmalas para no perderlas.', 5000);
        this.selectInitialMode('text');
        return;
      }
      this.router.navigate(['/viewer'], { queryParams: { id: this.existingTestPlanId } });
      return;
    }

    // En este flujo solo existe modo 'text'. Si ocultamos el generador,
    // la pantalla puede quedar vacía. Reiniciamos mostrando de nuevo el formulario.
    this.selectInitialMode('text');
  }

  onCellNameChanged(cellName: string) {
    this.cellName = cellName;
    this.generatorInitialCellName = cellName;
  }

  private async saveExistingTestPlanToDatabase(): Promise<string | null> {
    if (!this.existingTestPlanId) {
      throw new Error('No se encontró el ID del plan de pruebas a actualizar');
    }
    return this.planCreation.update(this.existingTestPlanId, this.planDraft());
  }

  public updateTestPlanTitle(): void {
    // La plantilla del nombre viene de Configuración > Parámetros globales (BD).
    this.testPlanTitle = this.planCreation.planTitle(this.huList);
    this.cdr.detectChanges();
  }
}
