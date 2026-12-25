import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { AiUnifiedService } from '@core/ai/ai-unified.service';
import { ToastService } from '@core/services/toast.service';
import { DbTestPlanWithRelations } from '@domain/models/database.model';
import { HUData } from '@domain/models/hu-data.model';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { TestPlanMapperService } from '@domain/usecases/data/test-plan-mapper.service';
import { describeError } from '@shared/utils/error-message';
import { logError } from '@shared/utils/log-error';
import { compactStaticSectionText } from '@shared/utils/static-section-text';
import { finalize, switchMap } from 'rxjs';

/** Columna de la tabla de planes donde se guarda cada sección. */
const COLUMN = {
  outOfScope: 'out_of_scope',
  strategy: 'strategy',
  limitations: 'limitations',
  assumptions: 'assumptions',
} as const;

type EditableSection = keyof typeof COLUMN;

interface SectionItem {
  key: EditableSection;
  title: string;
  value: string;
  loadingAI: boolean;
  errorAI: string | null;
}

const emptySection = (key: EditableSection, title: string): SectionItem => ({
  key,
  title,
  value: '',
  loadingAI: false,
  errorAI: null,
});

/** Secciones generales del plan (alcance, estrategia, limitaciones y supuestos): editar a mano o con IA. */
@Component({
  selector: 'app-general-sections-view',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './general-sections-view.component.html',
  styleUrls: ['./styles/layout-cards.scss', './styles/card-body.scss', './styles/topbar-grid.scss'],
})
export class GeneralSectionsViewComponent implements OnInit {
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly databaseService = inject(DatabaseService);
  private readonly mapper = inject(TestPlanMapperService);
  private readonly aiService = inject(AiUnifiedService);
  private readonly toastService = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);

  private testPlanId = '';
  private testPlanTitle = '';
  private huList: HUData[] = [];
  protected readonly isLoading = signal(true);

  protected readonly editingSectionKey = signal<EditableSection | null>(null);
  protected readonly editingBuffer = signal('');
  private readonly inlineEditor = viewChild<ElementRef<HTMLTextAreaElement>>('inlineEditor');

  protected readonly sections = signal<SectionItem[]>([
    emptySection('outOfScope', 'Fuera del Alcance'),
    emptySection('strategy', 'Estrategia'),
    emptySection('limitations', 'Limitaciones'),
    emptySection('assumptions', 'Supuestos'),
  ]);

  async ngOnInit(): Promise<void> {
    this.testPlanId = this.route.snapshot.paramMap.get('id') || '';
    this.testPlanTitle = history.state?.testPlanTitle || '';

    if (!this.testPlanId) {
      this.toastService.warning('No se encontró el plan de pruebas');
      this.goToPlanDetail();
      return;
    }
    await this.loadData();
  }

  private async loadData(): Promise<void> {
    // Muestra al instante la última versión cargada del plan y la actualiza por detrás.
    const cached = this.databaseService.getCachedTestPlan(this.testPlanId);
    if (cached) this.applyPlan(cached);
    this.isLoading.set(!cached);
    try {
      const plan = await this.databaseService.getTestPlanById(this.testPlanId);
      if (!plan) {
        this.toastService.error('No se pudo cargar el plan de pruebas');
        this.goToPlanDetail();
        return;
      }
      this.applyPlan(plan);
    } catch (error) {
      logError('Error cargando secciones generales', error);
      this.toastService.error('Error al cargar secciones generales del plan');
      this.goToPlanDetail();
    } finally {
      this.isLoading.set(false);
    }
  }

  private applyPlan(plan: DbTestPlanWithRelations): void {
    this.testPlanTitle = this.testPlanTitle || plan.title || '';
    this.huList = this.mapper.mapDbTestPlanToHUList(plan);
    this.sections.update((sections) =>
      sections.map((section) => ({ ...section, value: plan[COLUMN[section.key]] || '' })),
    );
  }

  goToPlansList(): void {
    this.router.navigate(['/viewer']);
  }

  goToPlanDetail(): void {
    if (this.testPlanId) this.router.navigate(['/viewer'], { queryParams: { id: this.testPlanId } });
    else this.goToPlansList();
  }

  goToCurrentPage(): void {
    this.router.navigate(['/viewer/general-sections', this.testPlanId], {
      state: { testPlanTitle: this.testPlanTitle },
    });
  }

  /** Edita la sección en su sitio; si se estaba editando otra, sale de ella sin guardar. */
  startEditing(section: SectionItem): void {
    this.editingSectionKey.set(section.key);
    this.editingBuffer.set(section.value);
    afterNextRender(() => this.inlineEditor()?.nativeElement.focus(), { injector: this.injector });
  }

  cancelEditing(): void {
    this.editingSectionKey.set(null);
    this.editingBuffer.set('');
  }

  /** Atajos dentro del editor inline: Ctrl/Cmd+Enter guarda, Esc cancela. */
  onEditorKeydown(event: KeyboardEvent, section: SectionItem): void {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      void this.saveSection(section);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.cancelEditing();
    }
  }

  async saveSection({ key, title }: SectionItem): Promise<void> {
    if (this.editingSectionKey() !== key) return;
    const value = this.editingBuffer();
    const loadingToastId = this.toastService.loading('Guardando...');
    const success = await this.saveValue(key, value);
    this.toastService.dismiss(loadingToastId);

    if (!success) {
      this.toastService.error('No se pudo guardar la sección');
      return;
    }
    this.cancelEditing();
    this.toastService.success(`"${title}" guardada`);
  }

  improveWithAI({ key, title, value, loadingAI }: SectionItem): void {
    if (loadingAI) return;
    this.patchSection(key, { loadingAI: true, errorAI: null });

    // Resumen optimizado: reparte el presupuesto entre TODAS las HUs (incluyendo
    // los títulos de escenarios) para que ninguna quede fuera del contexto cuando
    // hay muchas historias, evitando el truncado que dejaba HUs sin considerar.
    const huSummary = this.mapper.getHuSummaryForAI(this.huList, {
      maxChars: 6000,
      includeScenarios: true,
      includeDescription: true,
    });
    // Con el número de HU el servicio ajusta los límites del prompt: más HU = más contenido.
    this.aiService
      .generateEnhancedStaticSectionContent(title, value, huSummary, this.huList.length)
      .pipe(
        switchMap((content) => this.applyImprovement(key, title, content)),
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.patchSection(key, { loadingAI: false })),
      )
      .subscribe({
        error: (error) => {
          const message = describeError(error, 'Error desconocido al mejorar con IA');
          this.patchSection(key, { errorAI: message });
          this.toastService.error(`Error al mejorar "${title}": ${message}`);
        },
      });
  }

  private async applyImprovement(key: EditableSection, title: string, content: string): Promise<void> {
    if (!content?.trim()) {
      this.toastService.info(`"${title}" ya está completa`);
      return;
    }
    const saved = await this.saveValue(key, compactStaticSectionText(content, this.huList.length));
    if (saved) this.toastService.success(`"${title}" mejorada y guardada`);
    else this.toastService.error(`No se pudo guardar "${title}"`);
  }

  /** Guarda la sección en la BD y, si salió bien, la muestra. */
  private async saveValue(key: EditableSection, value: string): Promise<boolean> {
    const saved = await this.databaseService.updateTestPlan(this.testPlanId, { [COLUMN[key]]: value });
    if (saved) this.patchSection(key, { value });
    return saved;
  }

  private patchSection(key: EditableSection, change: Partial<SectionItem>): void {
    this.sections.update((sections) =>
      sections.map((section) => (section.key === key ? { ...section, ...change } : section)),
    );
  }
}
