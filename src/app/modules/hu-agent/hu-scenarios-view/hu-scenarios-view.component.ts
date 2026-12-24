import { ClickBoundaryDirective } from '@shared/directives/click-boundary.directive';
import { Component, OnDestroy, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, ActivatedRoute } from '@angular/router';
import { ExcelMatrixExporterComponent } from '@shared/components/excel-matrix-exporter/excel-matrix-exporter.component';
import { ConfirmationModalComponent } from '@shared/components/confirmation-modal/confirmation-modal.component';
import { HUData } from '@domain/models/hu-data.model';
import { sortTestCasesByPosition } from '@domain/usecases/data/database.service';
import { TestPlanMapperService } from '@domain/usecases/data/test-plan-mapper.service';
import { Subscription } from 'rxjs';
import { HuAgentChatComponent } from './hu-agent-chat/hu-agent-chat.component';
import { UserStoryGateway } from '@domain/models/user-story/gateway/user-story.gateway';
import { ScenarioRefineState } from './state/scenario-refine.state';
import { logError } from '@shared/utils/log-error';

@Component({
  selector: 'app-hu-scenarios-view',
  standalone: true,
  imports: [
    ClickBoundaryDirective,
    FormsModule,
    ExcelMatrixExporterComponent,
    ConfirmationModalComponent,
    HuAgentChatComponent,
  ],
  templateUrl: './hu-scenarios-view.component.html',
  styleUrls: [
    './styles/table.scss',
    './styles/toolbar.scss',
    './styles/editing.scss',
    './styles/editing-steps.scss',
    './styles/search.scss',
    './styles/refine-panel.scss',
  ],
})
export class HuScenariosViewComponent extends ScenarioRefineState implements OnInit, OnDestroy {
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private readonly userStories = inject(UserStoryGateway);
  private mapper = inject(TestPlanMapperService);
  isLoadingScenarios: boolean = false;
  scopeExpanded: boolean = false;
  private componentLoadedAt = Date.now();
  private huSyncSubscription: Subscription | null = null;

  ngOnInit(): void {
    const state = this.router.getCurrentNavigation()?.extras.state || history.state;

    if (state?.hu) {
      // Initialize with fresh data and clear cases to avoid flash of old data
      const initialHu = state.hu as HUData;
      this.testPlanId = state.testPlanId || '';
      this.testPlanTitle = state.testPlanTitle || '';

      // Check if we have a more recent version in sync service
      const latestHu = this.huSyncService.getLatestHu(initialHu.id);
      const sameRecord = latestHu?.dbUuid && initialHu.dbUuid && latestHu.dbUuid === initialHu.dbUuid;
      const resolvedHu = sameRecord ? latestHu! : initialHu;

      // ── Optimización: si el padre ya envió los test cases, usarlos directamente ──
      // Evita un segundo round-trip a user_stories que el padre ya hizo en
      // getHuWithTestCasesLoaded() → getUserStoryWithTestCases()
      const hasTestCasesFromState = (initialHu.detailedTestCases?.length ?? 0) > 0;

      if (hasTestCasesFromState) {
        // Los datos vienen completos del padre — no hace falta re-fetch
        this.hu = resolvedHu;
      } else {
        // Sin test cases en el state: inicializar vacío y cargar desde BD
        this.hu = { ...resolvedHu, detailedTestCases: [] };
      }

      this.componentLoadedAt = Date.now();

      if (!hasTestCasesFromState) {
        this.loadScenariosFromDb();
      } else {
        this.isLoadingScenarios = false;
      }

      this.subscribeToHuUpdates();
      return;
    }

    // ── Fallback: page refresh — recover from query params ──
    const huId = this.route.snapshot.queryParamMap.get('huId');
    const testPlanId = this.route.snapshot.queryParamMap.get('testPlanId');

    if (huId) {
      this.testPlanId = testPlanId || '';
      this.loadHuFromDatabase(huId);
      return;
    }

    this.toastService.warning('No se encontró la HU seleccionada');
  }

  /**
   * Carga la HU completa desde Supabase cuando se recarga la página (sin state)
   */
  private async loadHuFromDatabase(dbUuid: string): Promise<void> {
    this.isLoadingScenarios = true;
    this.cdr.detectChanges();

    try {
      const fullHuDb = await this.databaseService.getUserStoryWithTestCases(dbUuid);
      if (!fullHuDb) {
        this.toastService.warning('No se encontró la HU en la base de datos');
        this.goBackToHuTable();
        return;
      }

      // Recover test plan title from DB if we have testPlanId
      if (this.testPlanId && !this.testPlanTitle) {
        try {
          const header = await this.databaseService.getTestPlanHeaderById(this.testPlanId);
          this.testPlanTitle = header?.title || '';
        } catch {
          /* non-critical */
        }
      }

      // Map DB data to HUData using the existing mapper
      const mappedList = this.mapper.mapDbTestPlanToHUList({ user_stories: [fullHuDb] });
      if (mappedList && mappedList.length > 0) {
        this.hu = mappedList[0];
        this.componentLoadedAt = Date.now();
        this.subscribeToHuUpdates();
      } else {
        this.toastService.warning('No se pudo procesar la HU desde la base de datos');
        this.goBackToHuTable();
      }
    } catch (error) {
      logError('Error loading HU from database', error);
      this.toastService.error('Error al recuperar la HU desde la base de datos');
      this.goBackToHuTable();
    } finally {
      this.isLoadingScenarios = false;
      this.cdr.detectChanges();
    }
  }

  private async loadScenariosFromDb(): Promise<void> {
    if (!this.hu) return;

    try {
      this.isLoadingScenarios = true;
      this.cdr.detectChanges();

      const dbUuid = this.hu.dbUuid;
      const customId = this.hu.id;

      let data;
      if (dbUuid) {
        data = await this.userStories.findWithTestCases({ id: dbUuid });
      } else if (this.testPlanId) {
        data = await this.userStories.findWithTestCases({ testPlanId: this.testPlanId, customId });
      } else {
        return;
      }

      if (!data) return;

      const testCases = sortTestCasesByPosition(data.test_cases || []).map((tc: any) => ({
        dbId: tc.id,
        title: tc.title,
        preconditions: tc.preconditions,
        expectedResults: tc.expected_results,
        steps: (tc.test_case_steps || [])
          .sort((a: any, b: any) => (a.step_number || 0) - (b.step_number || 0))
          .map((s: any) => ({
            dbId: s.id,
            numero_paso: s.step_number,
            accion: s.action,
          })),
        isExpanded: false,
      }));

      if (this.hu) {
        this.hu.detailedTestCases = testCases;
        // CRITICAL: Guardar el UUID real para futuros guardados
        if (data.id) {
          this.hu.dbUuid = data.id;
        }
      }
    } catch (error) {
      logError('Error loading scenarios', error);
    } finally {
      this.isLoadingScenarios = false;
      this.cdr.detectChanges();
    }
  }

  private subscribeToHuUpdates(): void {
    if (!this.hu?.id) {
      return;
    }

    // Usar watchHuWithTimestamp para ignorar emisiones de cache previas a la carga del componente
    this.huSyncSubscription = this.huSyncService.watchHuWithTimestamp(this.hu.id).subscribe(({ hu, updatedAt }) => {
      // Ignorar si la actualización es anterior a cuando abrimos esta vista
      if (updatedAt < this.componentLoadedAt) return;

      this.hu = hu;
      this.cdr.detectChanges();
    });
  }

  ngOnDestroy(): void {
    this.refineSub?.unsubscribe();
    this.huSyncSubscription?.unsubscribe();
  }

  goToPlansList(): void {
    this.router.navigate(['/viewer']);
  }

  goToPlanDetail(): void {
    if (this.testPlanId) {
      this.router.navigate(['/viewer'], { queryParams: { id: this.testPlanId } });
    } else {
      this.router.navigate(['/viewer']);
    }
  }

  goBackToHuTable(): void {
    if (this.testPlanId) {
      this.router.navigate(['/viewer'], { queryParams: { id: this.testPlanId } });
    } else {
      this.router.navigate(['/viewer']);
    }
  }
}
