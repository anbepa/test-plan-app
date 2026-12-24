import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AiUnifiedService } from '@core/ai/ai-unified.service';
import { DetailedTestCase } from '@domain/models/hu-data.model';
import { DatabaseService } from '@domain/usecases/data/database.service';
import { aiUserMessage } from '@shared/utils/error-message';
import { logError, logWarning } from '@shared/utils/log-error';
import { ScenarioEditingStore } from './scenario-editing.store';
import { ScenariosStore } from './scenarios.store';

/** Ajuste de los escenarios con IA a partir de una indicación del analista. */
@Injectable()
export class ScenarioRefineStore {
  private readonly scenarios = inject(ScenariosStore);
  private readonly editing = inject(ScenarioEditingStore);
  private readonly ai = inject(AiUnifiedService);
  private readonly database = inject(DatabaseService);
  private readonly destroyRef = inject(DestroyRef);

  readonly isOpen = signal(false);
  readonly context = signal('');
  readonly isRefining = signal(false);
  readonly error = signal<string | null>(null);
  readonly quickTags = [
    'Solo happy path',
    'Casos negativos',
    'Validaciones de frontera',
    'Datos inválidos',
    'Solo 5 escenarios',
    'Flujo alternativo',
    'Creación de ruta crítica',
  ];

  toggle(): void {
    if (this.isOpen()) this.close();
    else this.open();
  }

  private open(): void {
    this.context.set(this.scenarios.hu()?.refinementContext || '');
    this.error.set(null);
    this.isOpen.set(true);
  }

  close(): void {
    if (this.isRefining()) return;
    this.isOpen.set(false);
    this.error.set(null);
  }

  hasTag(tag: string): boolean {
    return this.context().toLowerCase().includes(tag.toLowerCase());
  }

  /** Agrega o quita la etiqueta del contexto para combinar varias indicaciones. */
  toggleTag(tag: string): void {
    const context = this.context();
    if (this.hasTag(tag)) {
      const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const without = context.replace(new RegExp(`\\.?\\s*${escaped}`, 'i'), '');
      this.context.set(without.replace(/^\s*\.\s*/, '').trim());
    } else {
      this.context.set(context.trim() ? `${context.trim()}. ${tag}` : tag);
    }
  }

  /** Pide a la IA los escenarios ajustados y los guarda en la base de datos. */
  refine(): void {
    const hu = this.scenarios.hu();
    if (!hu || this.isRefining()) return;
    const context = this.context().trim();
    if (!context) {
      this.error.set('Escribe qué quieres ajustar, ampliar o priorizar.');
      return;
    }
    if (!hu.originalInput?.acceptanceCriteria?.trim()) {
      this.error.set('La HU no tiene criterios de aceptación guardados para refinar.');
      return;
    }
    this.error.set(null);
    this.isRefining.set(true);
    const technique = hu.refinementTechnique || hu.originalInput.selectedTechnique || 'Automática';
    const input = { ...hu.originalInput, contextSource: 'criteria' as const, codeContext: '' };
    let content = '';
    this.ai
      .refineTestCasesDirectStream(input, this.scenarios.cases(), technique, context)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (event) => (content = event.content || content),
        error: (error) => {
          logError('Error al refinar los escenarios con contexto', error);
          this.error.set(aiUserMessage(error) || 'No fue posible refinar los escenarios. Intenta de nuevo.');
          this.isRefining.set(false);
        },
        complete: () => void this.apply(content, context, technique),
      });
  }

  private async apply(content: string, context: string, technique: string): Promise<void> {
    const cases = parseRefinedCases(content);
    if (!cases?.length) {
      this.error.set('La IA no devolvió escenarios válidos. Intenta de nuevo.');
    } else if (
      await this.scenarios.saveAll(cases, `${cases.length} escenarios refinados y guardados`, {
        refinementContext: context,
        refinementTechnique: technique,
      })
    ) {
      this.database
        .updateUserStoryRefinement(this.scenarios.storyId()!, context, technique)
        .catch((error) => logWarning('No se pudo guardar el contexto de refinamiento', error));
      this.isOpen.set(false);
    }
    this.isRefining.set(false);
  }

  /** El agente de la HU aplica su propuesta: mismo guardado que la edición manual. */
  readonly applyFromAgent = async (cases: DetailedTestCase[], summary: string): Promise<boolean> =>
    !this.editing.isOpen() && this.scenarios.saveAll(cases, summary);
}

interface AiStep {
  accion?: string;
  action?: string;
}

/** Casos de la respuesta de la IA (JSON, a veces dentro de un bloque de código) o `null` si no es válida. */
function parseRefinedCases(content: string): DetailedTestCase[] | null {
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(content.slice(start, end + 1));
    return (parsed?.testCases || []).map((tc: Partial<DetailedTestCase>) => ({
      title: tc.title || '',
      preconditions: tc.preconditions || '',
      expectedResults: tc.expectedResults || '',
      steps: ((Array.isArray(tc.steps) ? tc.steps : []) as (string | AiStep)[]).map((step, index) => ({
        numero_paso: index + 1,
        accion: typeof step === 'string' ? step : step?.accion || step?.action || '',
      })),
      coveredCriteria: tc.coveredCriteria,
      technique: tc.technique,
    }));
  } catch {
    return null;
  }
}
