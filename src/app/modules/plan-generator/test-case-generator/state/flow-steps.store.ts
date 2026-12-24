import { Injectable, computed, inject } from '@angular/core';
import { BranchPickerStore } from './branch-picker.store';
import { CaseGenerationStore } from './case-generation.store';
import { CodeExplorerStore } from './code-explorer.store';
import { CodeTargetStore } from './code-target.store';
import { CriteriaStore } from './criteria.store';
import { ExtraBranchesStore } from './extra-branches.store';
import { FlowStep, FlowStepId, FlowStepStatus } from './generator.types';
import { GeneratorDom } from './generator-dom';
import { HuChangesStore } from './hu-changes.store';
import { HuFormStore } from './hu-form.store';
import { HuImportStore } from './hu-import.store';
import { StepPanelsStore } from './step-panels.store';
import { TechContextStore } from './tech-context.store';

type StepState = Pick<FlowStep, 'status' | 'summary'>;

const STATUS_LABELS: Record<FlowStepStatus, string> = {
  pending: 'Pendiente',
  running: 'En curso',
  done: 'Listo',
  stale: 'Desactualizado',
};

const state = (status: FlowStepStatus, summary: string): StepState => ({ status, summary });

/** Flujo de trabajo: HU → criterios → código → contexto técnico → generación. */
@Injectable()
export class FlowStepsStore {
  private readonly dom = inject(GeneratorDom);
  private readonly form = inject(HuFormStore);
  private readonly importer = inject(HuImportStore);
  private readonly criteria = inject(CriteriaStore);
  private readonly changes = inject(HuChangesStore);
  private readonly picker = inject(BranchPickerStore);
  private readonly extras = inject(ExtraBranchesStore);
  private readonly target = inject(CodeTargetStore);
  private readonly context = inject(TechContextStore);
  private readonly explorer = inject(CodeExplorerStore);
  private readonly generation = inject(CaseGenerationStore);
  private readonly panels = inject(StepPanelsStore);

  readonly steps = computed<FlowStep[]>(() => {
    const steps: ({ id: FlowStepId; title: string } & StepState)[] = [
      { id: 'hu', title: 'Historia de usuario', ...this.huState() },
      { id: 'criteria', title: 'Criterios', ...this.criteriaState() },
    ];
    if (this.form.usesCode()) {
      steps.push(
        { id: 'code', title: 'Código de la HU', ...this.codeState() },
        { id: 'context', title: 'Contexto técnico', ...this.contextState() },
      );
    }
    return steps.map((step, index) => ({ ...step, num: index + 1, statusLabel: STATUS_LABELS[step.status] }));
  });

  step(id: FlowStepId): FlowStep {
    return this.steps().find((step) => step.id === id)!;
  }

  // ── Abrir y resumir ──

  /** ¿El paso admite el botón Editar / Contraer? El contexto técnico siempre se ve: se revisa antes de generar. */
  canToggle(id: FlowStepId): boolean {
    return id !== 'context' && this.step(id).status === 'done';
  }

  /** Un paso completado se resume en una línea, salvo que el usuario lo abra o esté escribiendo en él. */
  isCollapsed(id: FlowStepId): boolean {
    return (
      this.canToggle(id) &&
      !this.panels.opened().includes(id) &&
      this.panels.focused() !== id &&
      !this.panels.notices()[id]
    );
  }

  goTo(id: FlowStepId): void {
    if (this.isCollapsed(id)) this.panels.toggle(id);
    this.dom.scrollToStep(id);
  }

  // ── Barra de generar ──

  /** Indica qué paso del flujo se ejecutará o está en curso. */
  readonly generateLabel = computed(() => {
    if (this.criteria.isNormalizing()) return 'Interpretando criterios…';
    if (this.explorer.isExploring()) return 'Explorando código…';
    if (this.generation.isGenerating()) return 'Generando…';
    if (this.form.usesCode() && this.context.isEmpty()) return 'Explorar código y generar casos';
    return 'Generar casos de prueba';
  });

  /** Lo que se enviará a la generación. */
  readonly generateSummary = computed(() => {
    const { status, summary } = this.criteriaState();
    const parts = status === 'done' ? [summary] : [];
    if (this.form.usesCode()) parts.push(this.codeState().summary, this.contextSummary());
    return parts.join(' · ');
  });

  private contextSummary(): string {
    if (this.explorer.isExploring()) return 'el agente está explorando el código…';
    return this.context.isEmpty() ? 'el código se explora automáticamente (1–3 min)' : 'contexto técnico listo';
  }

  // ── Estado de cada paso ──

  private readonly huState = computed<StepState>(() => {
    if (this.importer.isImporting()) return state('running', 'Importando desde Azure…');
    const id = this.form.huId().trim();
    const title = this.form.title().trim();
    const sprint = this.form.sprint().trim();
    const cell = this.form.cellName();
    if (id && title && sprint && cell && this.form.description().trim()) {
      return state('done', [id, title, cell, sprint].join(' · '));
    }
    return state('pending', id ? `HU ${id}` : 'Importa o escribe la HU');
  });

  private readonly criteriaState = computed<StepState>(() => {
    if (this.criteria.isNormalizing()) return state('running', 'Interpretando criterios…');
    if (this.criteria.isEmpty()) return state('pending', 'Sin criterios');
    if (this.criteria.needsNormalization()) {
      return state(this.criteria.isOutdated() ? 'stale' : 'pending', 'Se interpretan al salir del campo');
    }
    const count = this.criteria.count();
    return state('done', count ? `${count} criterios` : 'Listos');
  });

  private readonly codeState = computed<StepState>(() => {
    if (this.changes.isLoading()) return state('running', 'Buscando PRs y commits…');
    if (this.picker.isLoading()) return state('running', 'Cargando repositorios…');
    return this.target.isReady() ? state('done', this.codeSummary()) : state('pending', 'Elige el código a analizar');
  });

  private codeSummary(): string {
    const extras = this.extras.all().length;
    if (this.changes.isUsed()) {
      const groups = this.changes.selected();
      const files = groups.reduce((total, group) => total + group.files.length, 0);
      const added = extras ? ` · +${extras} rama(s) agregada(s)` : '';
      return `${groups.length} repo(s) · ${files} archivos${added}`;
    }
    if (extras) return `${extras} rama(s) elegida(s)${this.changes.isShown() ? ' · sin repos de la HU' : ''}`;
    const repository = this.picker.repository()?.name;
    return repository ? `${repository} · rama ${this.picker.branch()}` : `Rama ${this.picker.branch()}`;
  }

  private readonly contextState = computed<StepState>(() => {
    if (this.explorer.isExploring()) return state('running', 'El agente está explorando…');
    if (this.context.isEmpty()) return state('pending', 'Se explora al generar si no lo haces antes');
    if (this.context.isStale()) return state('stale', 'Los criterios cambiaron');
    const count = this.context.rows().length;
    return state('done', count ? `${count} criterios evaluados` : 'Listo para generar');
  });
}
