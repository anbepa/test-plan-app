import type { GeneratedScenarios } from '@core/ai/scenario-generation.service';
import type { StreamEvent } from '@core/ai/deepseek-client.service';
import type { CodeAgentEvent } from '@shared/models/code-agent.model';
import { buildDetailedTestCases } from './hu.fixture';

/** Contenido JSON que la IA entrega al terminar el stream (lo interpreta ScenarioGenerationService). */
export const AI_STREAM_CONTENT = '{"scope":"Consulta de saldo","testCases":[]}';

/** Evento intermedio del stream de generación. */
export const AI_STREAM_PARTIAL: StreamEvent = { reasoning: 'Analizando criterios…', content: '{"scope"', done: false };

/** Evento final del stream de generación. */
export const AI_STREAM_DONE: StreamEvent = { reasoning: 'Listo', content: AI_STREAM_CONTENT, done: true };

/** Escenarios ya interpretados a partir de la respuesta de la IA (copia nueva en cada llamada). */
export function buildGeneratedScenarios(overrides: Partial<GeneratedScenarios> = {}): GeneratedScenarios {
  const cases = buildDetailedTestCases();
  return {
    scope: 'Consulta de saldo de cuentas activas y bloqueadas.',
    cases,
    titles: cases.map((tc) => tc.title).join('\n'),
    coverageGap: [],
    ...overrides,
  };
}

/** Contexto técnico con matriz de cobertura CA-xx tal como la arma el agente de código. */
export const CODE_CONTEXT_WITH_COVERAGE = [
  'Matriz de cobertura:',
  '- [CA-01] "Se muestra el saldo disponible" → IMPLEMENTADO. Detalle: `SaldoService.consultar` (Fuente: a.java)',
  '- [CA-02] "Cuenta bloqueada" → PARCIAL. Solo valida el estado `BLOQUEADA`',
  '- [CA-03] "Mensaje al cliente" → SIN EVIDENCIA.',
].join('\n');

/** Eventos del agente de exploración de código hasta terminar. */
export const CODE_AGENT_EVENTS: CodeAgentEvent[] = [
  { type: 'progress', message: 'Leyendo archivos de la HU…' },
  {
    type: 'done',
    message: 'Exploración terminada.',
    context: CODE_CONTEXT_WITH_COVERAGE,
    filesReviewed: ['src/SaldoService.java'],
  },
];
