import { Directive, inject } from '@angular/core';
import { Subscription } from 'rxjs';
import { CodeExplorerAgentService } from '@core/ai/code-explorer-agent.service';
import { HuAgentService } from '@core/ai/hu-agent.service';
import { CodeExplorationInput, CriterionCodeStatus } from '@domain/models/code-agent.model';
import { CoverageRow } from './generator.types';
import { CODE_ERROR, CodeTargetState } from './code-target.state';
import { logWarning } from '@shared/utils/log-error';
import { describeError } from '@shared/utils/error-message';

/** Contexto técnico: exploración del código con el agente y cobertura de los criterios. */
@Directive()
export abstract class CodeContextState extends CodeTargetState {
  private codeExplorerAgent = inject(CodeExplorerAgentService);
  private huAgent = inject(HuAgentService, { optional: true });
  /** Exploración automática: se arma al cambiar la HU o el código a analizar (no se repite tras cancelar o fallar). */
  private autoExploreArmed = true;
  protected autoExploreTimer: ReturnType<typeof setTimeout> | null = null;
  codeExploring: boolean = false;
  codeAgentLog: string[] = [];
  codeContextText: string = '';
  codeFilesReviewed: string[] = [];
  codeContextEditing: boolean = false;
  protected codeAgentSub?: Subscription;
  /** Criterios y descripción con los que se exploró el código: si cambian, el contexto queda desactualizado. */
  private codeContextBasis: string = '';
  /** Pasos del agente y resumen técnico desplegados (la tabla de cobertura es lo principal). */
  showAgentLog: boolean = false;
  showCodeContextText: boolean = false;

  /** El contexto técnico se exploró con otros criterios o descripción. */
  get isCodeContextStale(): boolean {
    return (
      !!this.codeContextText.trim() && !!this.codeContextBasis && this.codeContextBasis !== this.currentCodeContextBasis
    );
  }

  private get currentCodeContextBasis(): string {
    return `${this.currentDescription.trim()}\n${this.effectiveCriteria.trim()}`;
  }

  /** Conteo de estados por criterio a partir de la matriz de cobertura del contexto técnico. */
  get codeCoverageSummary(): { key: CriterionCodeStatus; label: string; count: number; css: string }[] {
    if (!this.codeContextText || this.contextSource !== 'criteria-code') return [];
    const statuses = [
      { key: 'IMPLEMENTADO', label: 'Implementados', css: 'is-ok' },
      { key: 'PARCIAL', label: 'Parciales', css: 'is-partial' },
      { key: 'DIFERENTE', label: 'Diferentes', css: 'is-diff' },
      { key: 'SIN EVIDENCIA', label: 'Sin evidencia', css: 'is-missing' },
    ];
    const lines = this.codeContextText.split('\n').filter((line) => /\[CA-\d+\]/.test(line));
    return statuses
      .map((status) => ({
        key: status.key as CriterionCodeStatus,
        label: status.label,
        css: status.css,
        count: lines.filter((line) => new RegExp(`→\\s*${status.key}\\b`, 'i').test(line)).length,
      }))
      .filter((item) => item.count > 0);
  }

  readonly coverageStatuses: CriterionCodeStatus[] = ['IMPLEMENTADO', 'PARCIAL', 'DIFERENTE', 'SIN EVIDENCIA'];
  private coverageCache: { text: string; rows: CoverageRow[] } = { text: '', rows: [] };

  /** Matriz CA del contexto técnico (memoizada: el selector no se re-renderiza en cada ciclo). */
  get codeCoverageRows(): CoverageRow[] {
    if (this.coverageCache.text !== this.codeContextText) {
      const rows = this.codeContextText
        .split('\n')
        .map((line) => {
          const match = line.match(
            /^\s*[-*]\s*\[(CA-\d+)\]\s*"?(.*?)"?\s*→\s*(IMPLEMENTADO|PARCIAL|DIFERENTE|SIN EVIDENCIA)\b\.?\s*(.*)$/i,
          );
          if (!match) return null;
          const detail = match[4]
            .replace(/^Detalle:\s*/i, '')
            .replace(/\s*\(?\bFuentes?:.*$/i, '')
            .trim();
          const detailParts = detail
            .split(/(`[^`]+`)/)
            .filter(Boolean)
            .map((part) =>
              part.startsWith('`') && part.endsWith('`') && part.length > 1
                ? { text: part.slice(1, -1), code: true }
                : { text: part, code: false },
            );
          return {
            id: match[1],
            criterion: match[2],
            status: match[3].toUpperCase() as CriterionCodeStatus,
            detail,
            detailParts,
          };
        })
        .filter((row): row is CoverageRow => !!row);
      this.coverageCache = { text: this.codeContextText, rows };
    }
    return this.coverageCache.rows;
  }

  /** Corrige el estado de un criterio: el cambio va al texto que se envía a la generación. */
  setCoverageStatus(id: string, status: CriterionCodeStatus): void {
    const pattern = new RegExp(`(\\[${id}\\][^\\n]*?→\\s*)(IMPLEMENTADO|PARCIAL|DIFERENTE|SIN EVIDENCIA)`, 'i');
    this.codeContextText = this.codeContextText.replace(pattern, `$1${status}`);
  }

  /** Filtro de la tabla de cobertura (clic en un resumen); null = todos. */
  coverageFilter: CriterionCodeStatus | null = null;

  toggleCoverageFilter(status: CriterionCodeStatus): void {
    this.coverageFilter = this.coverageFilter === status ? null : status;
  }

  get visibleCoverageRows(): CoverageRow[] {
    const rows = this.codeCoverageRows;
    return this.coverageFilter ? rows.filter((row) => row.status === this.coverageFilter) : rows;
  }

  trackCoverageRow(_: number, row: CoverageRow): string {
    return row.id;
  }

  coverageStatusCss(status: CriterionCodeStatus): string {
    return {
      IMPLEMENTADO: 'md-status-ok',
      PARCIAL: 'md-status-partial',
      DIFERENTE: 'md-status-diff',
      'SIN EVIDENCIA': 'md-status-none',
    }[status];
  }

  editCodeContext(): void {
    this.codeContextEditing = true;
    this.growAndFocus('tcCodeContext');
  }

  /**
   * El contexto técnico se arma solo en cuanto hay HU con descripción y código listo; la generación de
   * escenarios sigue siendo a pedido. Se agrupan los cambios seguidos (selección de repo, rama, grupos)
   * y no se reintenta la misma combinación si el usuario canceló o falló.
   */
  scheduleAutoExplore(): void {
    if (this.autoExploreTimer) clearTimeout(this.autoExploreTimer);
    this.autoExploreTimer = setTimeout(() => {
      this.autoExploreTimer = null;
      if (
        !this.usesCodeContext ||
        !this.isCodeTargetReady ||
        this.codeContextText.trim() ||
        this.loadingScenarios ||
        this.loadingScope
      )
        return;
      if (!this.currentDescription.trim() || !this.currentHuId.trim()) return;
      if (!this.autoExploreArmed) return;
      // Si cambió el código a analizar mientras exploraba, se reinicia con la nueva selección.
      if (this.codeExploring) this.cancelCodeExploration();
      this.autoExploreArmed = false;
      this.exploreCode();
    }, 800);
  }

  exploreCode(onDone?: () => void): void {
    if (!this.isCodeTargetReady || this.codeExploring) return;
    if (!this.currentDescription.trim()) {
      this.codeAgentError = 'Escribe la descripción de la HU antes de explorar el código.';
      return;
    }
    // El juez evalúa la misma lista numerada que luego cubre la generación.
    if (this.needsCriteriaNormalization) {
      this.refreshNormalizedCriteria().then(() => this.exploreCode(onDone));
      return;
    }

    const repository = this.codeRepositories.find((repo) => repo.id === this.codeRepositoryId);

    this.dismissFlowNotice('context');
    this.codeExploring = true;
    this.codeAgentError = null;
    this.codeAgentLog = [];
    this.cdr.detectChanges();

    const workItemId = Number(this.currentHuId);
    const validHuId = Number.isInteger(workItemId) && workItemId > 0;
    // Ramas agregadas a mano (más la selección completa que aún no se pulsó "Agregar").
    const pending = this.pendingExtraTarget;
    const extraTargets = [
      ...this.codeExtraTargets,
      ...(pending && !this.isExtraTargetDuplicate(pending.repositoryId, pending.branch) ? [pending] : []),
    ];
    // Con ramas agregadas se analiza el conjunto; una sola rama manual sin vínculos sigue el flujo clásico.
    const combined =
      validHuId && (this.codeExtraTargets.length > 0 || (this.usesHuChangeset && extraTargets.length > 0));
    const useHuChanges = this.hasHuChangeset && !this.codeManualOverride;
    const explorationInput: CodeExplorationInput = {
      workItemId: (this.usesHuChangeset || combined) && validHuId ? workItemId : undefined,
      excludedGroups:
        useHuChanges && (this.usesHuChangeset || combined) ? Array.from(this.codeExcludedGroups) : undefined,
      extraTargets: combined ? extraTargets : undefined,
      ignoreWorkItemGroups: combined && !useHuChanges ? true : undefined,
      target:
        this.usesHuChangeset || combined || !this.isManualCodeTargetReady
          ? null
          : {
              project: this.codeProject,
              repositoryId: this.codeRepositoryId,
              repositoryName: repository?.name || this.codeRepositoryId,
              branch: this.codeBranch,
              commitId: this.codeSelectedCommit,
              scopePath: '/',
              baseBranch: this.extraBaseBranch,
            },
      mode: this.contextSource,
      description: this.currentDescription,
      acceptanceCriteria: this.effectiveCriteria,
      userRequest: '',
    };
    const huKey = this.currentHuId.trim();
    this.codeAgentSub = this.codeExplorerAgent.explore(explorationInput).subscribe({
      next: (event) => {
        this.codeAgentLog = [...this.codeAgentLog, event.message].slice(-40);
        if (event.type === 'done' && event.context) {
          this.codeContextText = event.context;
          // Memoria del agente de la HU: el chat de "Ver escenarios" parte de este contexto (no de cero).
          const { workItemId, excludedGroups, extraTargets, ignoreWorkItemGroups, target, mode } = explorationInput;
          this.huAgent
            ?.saveTechnicalContext(
              huKey,
              event.context,
              { workItemId, excludedGroups, extraTargets, ignoreWorkItemGroups, target, mode },
              event.filesReviewed || [],
            )
            ?.catch((error) =>
              logWarning(
                '[HU_AGENT] No se guardó el contexto técnico en la memoria de la HU',
                error?.message || error,
              ),
            );
          this.codeFilesReviewed = event.filesReviewed || [];
          this.codeContextBasis = this.currentCodeContextBasis;
          this.codeContextEditing = false;
        }
        this.cdr.detectChanges();
      },
      error: (error) => {
        this.codeExploring = false;
        this.codeAgentError = describeError(error, CODE_ERROR);
        this.toastService.error(this.codeAgentError);
        this.cdr.detectChanges();
      },
      complete: () => {
        this.codeExploring = false;
        this.cdr.detectChanges();
        setTimeout(() => this.autoGrowFormTextareas(), 0);
        if (this.codeContextText.trim() && onDone) onDone();
      },
    });
  }

  cancelCodeExploration(): void {
    if (this.codeAgentSub) {
      this.codeAgentSub.unsubscribe();
      this.codeAgentSub = undefined;
    }
    if (this.codeExploring) {
      this.codeExploring = false;
      this.codeAgentLog = [...this.codeAgentLog, 'Exploración cancelada.'];
    }
  }

  /** reason: por qué se descarta, para explicarlo en el paso "Contexto técnico". */
  clearCodeContext(reason?: string): void {
    this.autoExploreArmed = true;
    this.scheduleAutoExplore();
    if (reason && this.codeContextText.trim()) {
      this.setFlowNotice(
        'context',
        `Se descartó el contexto técnico porque ${reason}. Se vuelve a explorar automáticamente.`,
      );
    }
    this.codeContextBasis = '';
    this.codeContextText = '';
    this.codeFilesReviewed = [];
    this.codeAgentLog = [];
    this.codeAgentError = null;
  }
}
