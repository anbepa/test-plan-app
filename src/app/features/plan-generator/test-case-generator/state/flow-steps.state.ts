import { Directive } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { FlowStepId, FlowStepStatus, FlowStep, FLOW_STATUS_LABELS, COLLAPSIBLE_STEPS } from './generator.types';
import { CodeContextState } from './code-context.state';

/** Pasos del flujo: estado de cada uno, cuáles se resumen y qué falta para generar. */
@Directive()
export abstract class FlowStepsState extends CodeContextState {
  // ---- Flujo de trabajo: HU → criterios → código → contexto técnico → generación ----

  get flowSteps(): FlowStep[] {
    const ids: FlowStepId[] = this.usesCodeContext
      ? ['hu', 'criteria', 'code', 'context', 'generate']
      : ['hu', 'criteria', 'generate'];
    return ids.map((id, index) => {
      const { title, status, summary } = this.describeFlowStep(id);
      return { id, num: index + 1, title, status, statusLabel: FLOW_STATUS_LABELS[status], summary };
    });
  }

  flowStep(id: FlowStepId): FlowStep {
    return this.flowSteps.find((step) => step.id === id)!;
  }

  private describeFlowStep(id: FlowStepId): { title: string; status: FlowStepStatus; summary: string } {
    switch (id) {
      case 'hu': {
        const ready = !!(
          this.currentHuId.trim() &&
          this.currentHuTitle.trim() &&
          this.currentDescription.trim() &&
          this.cellName &&
          this.currentSprint.trim()
        );
        return {
          title: 'Historia de usuario',
          status: this.azureImportLoading ? 'running' : ready ? 'done' : 'pending',
          summary: this.azureImportLoading
            ? 'Importando desde Azure…'
            : ready
              ? [this.currentHuId.trim(), this.currentHuTitle.trim(), this.cellName, this.currentSprint.trim()].join(
                  ' · ',
                )
              : this.currentHuId.trim()
                ? `HU ${this.currentHuId.trim()}`
                : 'Importa o escribe la HU',
        };
      }
      case 'criteria': {
        const raw = this.currentAcceptanceCriteria.trim();
        if (this.normalizingCriteria)
          return { title: 'Criterios', status: 'running', summary: 'Interpretando criterios…' };
        if (!raw)
          return {
            title: 'Criterios',
            status: this.contextSource === 'code' ? 'optional' : 'pending',
            summary: this.contextSource === 'code' ? 'El código define las reglas' : 'Sin criterios',
          };
        if (this.needsCriteriaNormalization)
          return {
            title: 'Criterios',
            status: this.normalizedCriteria ? 'stale' : 'pending',
            summary: 'Se interpretan al salir del campo',
          };
        return {
          title: 'Criterios',
          status: 'done',
          summary: this.normalizedCriteriaCount ? `${this.normalizedCriteriaCount} criterios` : 'Listos',
        };
      }
      case 'code': {
        const loading = this.codeLoadingHuChanges || this.codeLoadingTarget;
        let summary = 'Elige el código a analizar';
        const extras = this.codeExtraTargets.length + (this.pendingExtraTarget ? 1 : 0);
        if (this.usesHuChangeset) {
          const groups = this.codeHuChangeGroups.filter((group) => this.isChangeGroupSelected(group));
          summary =
            `${groups.length} repo(s) · ${groups.reduce((total, group) => total + group.files.length, 0)} archivos` +
            (extras ? ` · +${extras} rama(s) agregada(s)` : '');
        } else if (extras > 0) {
          summary =
            `${extras} rama(s) elegida(s)` +
            (this.hasHuChangeset && !this.codeManualOverride ? ' · sin repos de la HU' : '');
        } else if (this.isManualCodeTargetReady) {
          const repo = this.codeRepositories.find((r) => r.id === this.codeRepositoryId)?.name;
          summary = repo ? `${repo} · rama ${this.codeBranch}` : `Rama ${this.codeBranch}`;
        }
        return {
          title: 'Código de la HU',
          status: loading ? 'running' : this.isCodeTargetReady ? 'done' : 'pending',
          summary: loading
            ? this.codeLoadingHuChanges
              ? 'Buscando PRs y commits…'
              : 'Cargando repositorios…'
            : summary,
        };
      }
      case 'context': {
        if (this.codeExploring)
          return { title: 'Contexto técnico', status: 'running', summary: 'El agente está explorando…' };
        if (!this.codeContextText.trim())
          return {
            title: 'Contexto técnico',
            status: 'pending',
            summary: 'Se explora al generar si no lo haces antes',
          };
        if (this.isCodeContextStale)
          return { title: 'Contexto técnico', status: 'stale', summary: 'Los criterios cambiaron' };
        return {
          title: 'Contexto técnico',
          status: 'done',
          summary: this.codeCoverageRows.length
            ? `${this.codeCoverageRows.length} criterios evaluados`
            : 'Listo para generar',
        };
      }
      case 'generate':
        return {
          title: 'Generar matriz',
          status: this.loadingScope || this.loadingScenarios ? 'running' : 'pending',
          summary: this.loadingScope || this.loadingScenarios ? 'Generando escenarios…' : 'Revisa y genera',
        };
    }
  }

  /** Texto del botón principal: indica qué paso del flujo se ejecutará o está en curso. */
  get generateButtonLabel(): string {
    if (this.normalizingCriteria) return 'Interpretando criterios…';
    if (this.codeExploring) return 'Explorando código…';
    if (this.loadingScope || this.loadingScenarios) return 'Generando…';
    if (this.usesCodeContext && !this.codeContextText.trim()) return 'Explorar código y generar casos';
    return 'Generar casos de prueba';
  }

  scrollToFlowStep(id: FlowStepId): void {
    if (this.isStepCollapsed(id)) this.toggleStep(id);
    setTimeout(() => {
      this.elRef.nativeElement
        .querySelector(`#flow-step-${id}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  /** Un paso completado se resume en una línea, salvo que el usuario lo abra o esté escribiendo en él. */
  isStepCollapsed(id: FlowStepId): boolean {
    return (
      COLLAPSIBLE_STEPS.includes(id) &&
      this.flowStep(id)?.status === 'done' &&
      !this.openedSteps.has(id) &&
      this.focusedStep !== id &&
      !this.flowNotices[id]
    );
  }

  /** ¿El paso admite el botón Editar / Contraer? */
  canToggleStep(id: FlowStepId): boolean {
    return COLLAPSIBLE_STEPS.includes(id) && this.flowStep(id)?.status === 'done';
  }

  /** Editar / Contraer: depende solo de si el usuario abrió el paso, no del foco. */
  toggleStep(id: FlowStepId): void {
    if (!this.openedSteps.has(id)) {
      this.openedSteps.add(id);
      setTimeout(() => this.autoGrowFormTextareas());
    } else {
      this.openedSteps.delete(id);
      if (this.focusedStep === id) this.focusedStep = null;
    }
  }

  onStepFocusIn(id: FlowStepId, event: FocusEvent): void {
    // El foco que toma el propio botón Editar/Contraer no abre el paso: lo decide el clic.
    if ((event.target as HTMLElement | null)?.closest('.flow-step-toggle')) return;
    this.focusedStep = id;
  }

  onStepFocusOut(id: FlowStepId, event: FocusEvent): void {
    const section = event.currentTarget as HTMLElement | null;
    if (section?.contains(event.relatedTarget as Node | null)) return;
    // Si el foco sale por un clic (p. ej. en "Generar"), contraer el paso ahora
    // movería la página antes de soltar el botón y el clic se perdería: se
    // contrae justo después de soltar, cuando el clic ya se registró.
    if (this.pointerIsDown) {
      this.pendingFocusOutStep = id;
      return;
    }
    // En pantallas táctiles el foco sale con el "mousedown" de compatibilidad,
    // que llega DESPUÉS de soltar el dedo y justo antes del click: contraer de
    // inmediato movía el botón y el toque se perdía. Se espera un instante.
    this.scheduleStepCollapse(id, 300);
  }

  private stepCollapseTimer: ReturnType<typeof setTimeout> | null = null;

  private scheduleStepCollapse(step: FlowStepId, delayMs: number): void {
    if (this.stepCollapseTimer) clearTimeout(this.stepCollapseTimer);
    this.stepCollapseTimer = setTimeout(() => {
      this.stepCollapseTimer = null;
      if (this.focusedStep === step && !this.isFocusInsideStep(step)) {
        this.focusedStep = null;
        this.cdr.markForCheck();
      }
    }, delayMs);
  }

  private pointerIsDown = false;
  private pendingFocusOutStep: FlowStepId | null = null;

  /**
   * Escuchas globales de puntero FUERA de la detección de cambios de Angular:
   * con @HostListener cada toque disparaba una revisión que reconstruía parte
   * del DOM, y Safari en iOS descarta el toque cuando la página cambia durante
   * él (los radios y botones "no hacían nada"). Solo se vuelve a la zona de
   * Angular cuando hay que contraer un paso.
   */
  private readonly onPointerDownOutside = () => {
    this.pointerIsDown = true;
  };
  private readonly onPointerUpOutside = () => {
    this.pointerIsDown = false;
    if (this.pendingFocusOutStep) this.ngZone.run(() => this.onDocumentPointerUp());
  };

  protected bindPointerTracking(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    this.ngZone.runOutsideAngular(() => {
      document.addEventListener('pointerdown', this.onPointerDownOutside, true);
      document.addEventListener('pointerup', this.onPointerUpOutside, true);
      document.addEventListener('pointercancel', this.onPointerUpOutside, true);
    });
  }

  protected unbindPointerTracking(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    document.removeEventListener('pointerdown', this.onPointerDownOutside, true);
    document.removeEventListener('pointerup', this.onPointerUpOutside, true);
    document.removeEventListener('pointercancel', this.onPointerUpOutside, true);
  }

  private onDocumentPointerUp(): void {
    const step = this.pendingFocusOutStep;
    if (!step) return;
    this.pendingFocusOutStep = null;
    // Después del click que sigue a pointerup (con margen para táctil).
    this.scheduleStepCollapse(step, 300);
  }

  private isFocusInsideStep(id: FlowStepId): boolean {
    const section = this.elRef.nativeElement.querySelector(`#flow-step-${id}`) as HTMLElement | null;
    return !!section && section.contains(document.activeElement);
  }

  /** Qué falta para poder generar, en el mismo orden que valida isFormInvalidForGeneration(). */
  get generateBlockers(): { label: string; step: FlowStepId }[] {
    const blockers: { label: string; step: FlowStepId }[] = [];
    if (!this.currentHuId) blockers.push({ label: 'ID de la HU', step: 'hu' });
    if (!this.currentHuTitle) blockers.push({ label: 'título', step: 'hu' });
    if (!this.currentSprint) blockers.push({ label: 'sprint', step: 'hu' });
    if (!this.currentDescription) blockers.push({ label: 'descripción', step: 'hu' });
    if (this.contextSource !== 'code' && !this.currentAcceptanceCriteria)
      blockers.push({ label: 'criterios de aceptación', step: 'criteria' });
    if (this.usesCodeContext && !this.isCodeTargetReady) blockers.push({ label: 'código a analizar', step: 'code' });
    return blockers;
  }

  /** Resumen de lo que se enviará a la generación, para la barra de acción. */
  get generateSummary(): string {
    const parts: string[] = [];
    const criteria = this.flowStep('criteria');
    if (criteria.status === 'done') parts.push(criteria.summary);
    if (this.usesCodeContext) {
      parts.push(this.flowStep('code').summary);
      parts.push(
        this.codeExploring
          ? 'el agente está explorando el código…'
          : this.codeContextText.trim()
            ? 'contexto técnico listo'
            : 'el código se explora automáticamente (1–3 min)',
      );
    }
    return parts.join(' · ');
  }

  /** Hay un proceso en curso (interpretar, explorar o generar): la barra no muestra "listo". */
  get isFlowBusy(): boolean {
    return this.normalizingCriteria || this.codeExploring || this.loadingScope || this.loadingScenarios;
  }

  isFormInvalidForGeneration(): boolean {
    if (!this.huFormDirective()?.form || !this.currentGenerationMode) return true;
    const commonRequired = !this.currentSprint || !this.currentHuTitle;
    // En modo "Repositorio + rama" los criterios son opcionales: el código es la fuente principal.
    const criteriaMissing = this.contextSource !== 'code' && !this.currentAcceptanceCriteria;
    const codeTargetMissing = this.usesCodeContext && !this.isCodeTargetReady;
    return (
      !this.currentHuId ||
      !this.currentDescription ||
      criteriaMissing ||
      codeTargetMissing ||
      commonRequired ||
      this.codeExploring
    );
  }
}
