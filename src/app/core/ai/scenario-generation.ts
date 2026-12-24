import { logWarning } from '@shared/utils/log-error';
// Lógica de generación de escenarios de "Generar planes de prueba".

/** Caso de prueba tal como lo devuelve la IA (JSON sin validar). */
export type AiScenarioCase = Record<string, unknown> & {
  coveredCriteria?: string[];
  preconditions?: unknown;
  executionLayer?: unknown;
  technicalReference?: unknown;
};

/** JSON final de generación/refinamiento devuelto por la IA. */
export interface ParsedScenarioResult {
  scope?: string;
  testCases?: AiScenarioCase[];
  [key: string]: unknown;
}

/** Parsea el contenido JSON del stream final (con recuperación de JSON truncado). */
export function parseStreamResult(content: string): ParsedScenarioResult | null {
  if (!content) return null;
  const clean = content
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();

  try {
    return JSON.parse(clean);
  } catch {
    /* continuar con estrategias de recuperación */
  }

  // Extraer el bloque JSON más externo
  const start = clean.indexOf('{');
  if (start === -1) {
    logWarning('[GENERATION] No se encontró JSON en el stream');
    return null;
  }
  const candidate = clean.slice(start);
  try {
    return JSON.parse(candidate);
  } catch {
    /* posible JSON truncado */
  }

  const repaired = repairTruncatedJson(candidate);
  if (repaired) {
    try {
      const parsed = JSON.parse(repaired);
      logWarning('[GENERATION] JSON truncado recuperado parcialmente');
      return parsed;
    } catch {
      /* no recuperable */
    }
  }

  logWarning('[GENERATION] No se pudo parsear JSON del stream');
  return null;
}

/**
 * Intenta cerrar un JSON truncado (stream cortado) descartando el último
 * fragmento incompleto y balanceando llaves/corchetes.
 */
function repairTruncatedJson(text: string): string | null {
  let inString = false;
  let escaped = false;
  const stack: string[] = [];
  let lastSafeIndex = -1;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{' || ch === '[') {
      stack.push(ch === '{' ? '}' : ']');
      continue;
    }
    if (ch === '}' || ch === ']') {
      stack.pop();
      lastSafeIndex = i;
      continue;
    }
  }

  if (stack.length === 0) return null;
  if (lastSafeIndex === -1) return null;

  // Cortar después del último elemento completo y cerrar lo que falte
  const truncated = text.slice(0, lastSafeIndex + 1);

  // Recalcular el stack sobre el texto recortado
  const closers: string[] = [];
  inString = false;
  escaped = false;
  for (let i = 0; i < truncated.length; i++) {
    const ch = truncated[i];
    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      closers.push('}');
      continue;
    }
    if (ch === '[') {
      closers.push(']');
      continue;
    }
    if (ch === '}' || ch === ']') {
      closers.pop();
      continue;
    }
  }

  return truncated + closers.reverse().join('');
}

/** Petición para completar SOLO los casos de criterios sin cobertura (misma que "Generar planes"). */
export function coverageRepairRequest(gap: readonly string[], existingTitles: readonly string[]): string {
  return (
    `Completa la cobertura de la matriz: genera SOLO casos nuevos que cubran ${gap.join(', ')}. ` +
    `Ya existen estos casos (no los repitas): ${existingTitles.join(' | ')}.`
  );
}

/** Casos nuevos que realmente cubren algún criterio del hueco. */
export function casesCoveringGap(
  testCases: readonly AiScenarioCase[] | undefined,
  gap: readonly string[],
): AiScenarioCase[] {
  return (testCases || []).filter((tc) => (tc.coveredCriteria || []).some((id: string) => gap.includes(id)));
}

/** Agrega la "Referencia técnica" a las precondiciones de casos de back (igual que "Generar planes"). */
export function withTechnicalReference(tc: unknown, contextSource: string): AiScenarioCase {
  const { executionLayer, technicalReference, ...rest } = (tc || {}) as AiScenarioCase;
  const reference = String(technicalReference || '').trim();
  let preconditions = String(rest.preconditions || '').trim();
  if (
    contextSource !== 'criteria' &&
    String(executionLayer || '').toLowerCase() === 'back' &&
    reference &&
    !/referencia técnica/i.test(preconditions)
  ) {
    preconditions =
      `${preconditions}${preconditions && !/[.]$/.test(preconditions) ? '.' : ''} Referencia técnica: ${reference}`.trim();
  }
  return { ...rest, preconditions };
}
