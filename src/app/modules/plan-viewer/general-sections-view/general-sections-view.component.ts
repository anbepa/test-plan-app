import { compactStaticSectionText } from '@shared/utils/static-section-text';

import {
  ChangeDetectionStrategy,
  AfterViewChecked,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  NgZone,
  OnInit,
  inject,
  viewChild
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { catchError, finalize, from, of, switchMap } from 'rxjs';
import { AiUnifiedService } from '@core/ai/ai-unified.service';
import { ToastService } from '@core/services/toast.service';
import { DatabaseService, DbTestPlan } from '@domain/usecases/data/database.service';
import { TestPlanMapperService } from '@domain/usecases/data/test-plan-mapper.service';
import { HUData } from '@domain/models/hu-data.model';
import { StaticSectionName } from '@domain/models/general-sections.model';
import { logError } from '@shared/utils/log-error';

interface SectionItem {
  key: StaticSectionName;
  title: string;
  value: string;
  editable: boolean;
  aiEnabled: boolean;
  loadingAI: boolean;
  errorAI: string | null;
}

@Component({
  selector: 'app-general-sections-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [FormsModule],
  templateUrl: './general-sections-view.component.html',
  styleUrls: ['./styles/layout-cards.scss', './styles/card-body.scss', './styles/topbar-grid.scss'],
})
export class GeneralSectionsViewComponent implements OnInit, AfterViewChecked {
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private databaseService = inject(DatabaseService);
  private mapper = inject(TestPlanMapperService);
  private aiService = inject(AiUnifiedService);
  private toastService = inject(ToastService);
  private cdr = inject(ChangeDetectorRef);
  private ngZone = inject(NgZone);
  private destroyRef = inject(DestroyRef);

  testPlanId: string = '';
  testPlanTitle: string = '';
  isLoading = true;

  huList: HUData[] = [];
  editingSectionKey: StaticSectionName | null = null;
  editingBuffer = '';

  readonly inlineEditor = viewChild<ElementRef<HTMLTextAreaElement>>('inlineEditor');
  private pendingFocus = false;

  sections: SectionItem[] = [
    {
      key: 'outOfScope',
      title: 'Fuera del Alcance',
      value: '',
      editable: true,
      aiEnabled: true,
      loadingAI: false,
      errorAI: null,
    },
    {
      key: 'strategy',
      title: 'Estrategia',
      value: '',
      editable: true,
      aiEnabled: true,
      loadingAI: false,
      errorAI: null,
    },
    {
      key: 'limitations',
      title: 'Limitaciones',
      value: '',
      editable: true,
      aiEnabled: true,
      loadingAI: false,
      errorAI: null,
    },
    {
      key: 'assumptions',
      title: 'Supuestos',
      value: '',
      editable: true,
      aiEnabled: true,
      loadingAI: false,
      errorAI: null,
    },
  ];

  async ngOnInit(): Promise<void> {
    this.testPlanId = this.route.snapshot.paramMap.get('id') || '';
    this.testPlanTitle = history.state?.testPlanTitle || '';

    if (!this.testPlanId) {
      this.toastService.warning('No se encontró el plan de pruebas');
      this.goBack();
      return;
    }

    await this.loadData();
  }

  private async loadData(): Promise<void> {
    // Muestra al instante la última versión cargada del plan y la actualiza por detrás.
    const cached = this.databaseService.getCachedTestPlan(this.testPlanId);
    if (cached) this.applyPlan(cached);
    this.isLoading = !cached;
    try {
      const plan = await this.databaseService.getTestPlanById(this.testPlanId);
      if (!plan) {
        this.toastService.error('No se pudo cargar el plan de pruebas');
        this.goBack();
        return;
      }
      this.applyPlan(plan);
    } catch (error) {
      logError('Error cargando secciones generales', error);
      this.toastService.error('Error al cargar secciones generales del plan');
      this.goBack();
    } finally {
      this.isLoading = false;
      this.cdr.markForCheck();
    }
  }

  private applyPlan(plan: any): void {
    this.testPlanTitle = this.testPlanTitle || plan.title || '';
    this.huList = this.mapper.mapDbTestPlanToHUList(plan);
    this.setSectionValue('outOfScope', plan.out_of_scope || '');
    this.setSectionValue('strategy', plan.strategy || '');
    this.setSectionValue('limitations', plan.limitations || '');
    this.setSectionValue('assumptions', plan.assumptions || '');
  }

  goBack(): void {
    this.goToPlanDetail();
  }

  goToPlansList(): void {
    this.router.navigate(['/viewer']);
  }

  goToPlanDetail(): void {
    if (this.testPlanId) {
      this.router.navigate(['/viewer'], { queryParams: { id: this.testPlanId } });
      return;
    }

    this.router.navigate(['/viewer']);
  }

  goToCurrentPage(): void {
    if (!this.testPlanId) return;

    this.router.navigate(['/viewer/general-sections', this.testPlanId], {
      state: { testPlanTitle: this.testPlanTitle },
    });
  }

  startEditing(section: SectionItem): void {
    if (this.editingSectionKey !== null && this.editingSectionKey !== section.key) {
      // Salir del anterior sin guardar
      this.cancelEditing();
    }
    this.editingSectionKey = section.key;
    this.editingBuffer = section.value || '';
    this.pendingFocus = true;
  }

  cancelEditing(): void {
    this.editingSectionKey = null;
    this.editingBuffer = '';
  }

  /** Atajos dentro del editor inline: Ctrl/Cmd+Enter guarda, Esc cancela. */
  onEditorKeydown(event: KeyboardEvent, section: SectionItem): void {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      this.saveSection(section);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      this.cancelEditing();
    }
  }

  /** Enfoca el textarea al entrar en modo edición (edit-in-place). */
  ngAfterViewChecked(): void {
    const inlineEditor = this.inlineEditor();
    if (this.pendingFocus && inlineEditor) {
      const el = inlineEditor.nativeElement;
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
      this.pendingFocus = false;
    }
  }

  async saveSection(section: SectionItem): Promise<void> {
    if (this.editingSectionKey !== section.key) return;

    const updates = this.buildDbUpdate(section.key, this.editingBuffer);
    const loadingToastId = this.toastService.loading('Guardando...');
    const success = await this.databaseService.updateTestPlan(this.testPlanId, updates);
    this.toastService.dismiss(loadingToastId);

    if (!success) {
      this.toastService.error('No se pudo guardar la sección');
      return;
    }

    section.value = this.editingBuffer;
    this.editingSectionKey = null;
    this.editingBuffer = '';
    this.toastService.success(`"${section.title}" guardada`);
    this.cdr.detectChanges();
  }

  improveWithAI(section: SectionItem): void {
    if (!section.aiEnabled || section.loadingAI) return;

    section.loadingAI = true;
    section.errorAI = null;
    this.cdr.detectChanges();

    // Resumen optimizado: reparte el presupuesto entre TODAS las HUs (incluyendo
    // los títulos de escenarios) para que ninguna quede fuera del contexto cuando
    // hay muchas historias, evitando el truncado que dejaba HUs sin considerar.
    const huSummary = this.mapper.getHuSummaryForAI(this.huList, {
      maxChars: 6000,
      includeScenarios: true,
      includeDescription: true,
    });

    // Pasar el conteo de HUs al servicio para que ajuste dinámicamente los límites
    // del prompt según la complejidad: más HUs = más espacio para contenido denso.
    this.aiService
      .generateEnhancedStaticSectionContent(section.title, section.value || '', huSummary, this.huList.length)
      .pipe(
        switchMap((enhancedContent: string) => {
          if (!enhancedContent || !enhancedContent.trim()) {
            this.ngZone.run(() => {
              this.toastService.info(`"${section.title}" ya está completa`);
              this.cdr.detectChanges();
            });
            return of(null);
          }

          const compact = this.compactStaticSectionContent(enhancedContent);
          const updates = this.buildDbUpdate(section.key, compact);

          return from(this.databaseService.updateTestPlan(this.testPlanId, updates)).pipe(
            switchMap((success: boolean) => {
              this.ngZone.run(() => {
                if (!success) {
                  this.toastService.error(`No se pudo guardar "${section.title}"`);
                } else {
                  section.value = compact;
                  this.toastService.success(`"${section.title}" mejorada y guardada`);
                }
                this.cdr.detectChanges();
              });
              return of(success ? compact : null);
            }),
          );
        }),
        catchError((err) => {
          const errorMsg = err?.userMessage || err?.message || 'Error desconocido al mejorar con IA';
          this.ngZone.run(() => {
            section.errorAI = errorMsg;
            this.toastService.error(`Error al mejorar "${section.title}": ${errorMsg}`);
            this.cdr.detectChanges();
          });
          return of(null);
        }),
        finalize(() => {
          this.ngZone.run(() => {
            section.loadingAI = false;
            this.cdr.detectChanges();
          });
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe();
  }

  updateEditingBuffer(value: string): void {
    this.editingBuffer = value;
  }

  private setSectionValue(key: StaticSectionName, value: string): void {
    const target = this.sections.find((section) => section.key === key);
    if (target) {
      target.value = value;
    }
  }

  private buildDbUpdate(key: StaticSectionName, value: string): Partial<DbTestPlan> {
    switch (key) {
      case 'outOfScope':
        return { out_of_scope: value };
      case 'strategy':
        return { strategy: value };
      case 'limitations':
        return { limitations: value };
      case 'assumptions':
        return { assumptions: value };
      default:
        return {};
    }
  }

  private compactStaticSectionContent(content: string): string {
    return compactStaticSectionText(content, this.huList.length);
  }
}
