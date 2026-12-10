/**
 * Modelo por etapa del Modo agente (criterio calidad/costo, como recomienda la guía de
 * eficiencia de tokens de Copilot: modelos livianos para tareas simples y el fuerte
 * solo donde se decide la calidad). Lógica pura, sin Angular.
 */

export type AiStage = 'criteria' | 'code' | 'scenarios' | 'judge' | 'repair' | 'sections' | 'risks' | 'qa_data';

export interface AiStageDefinition {
  key: AiStage;
  label: string;
  hint: string;
  /** light = tarea simple y acotada; strong = decide la calidad del plan. */
  tier: 'light' | 'strong';
}

export const AI_STAGES: readonly AiStageDefinition[] = [
  { key: 'criteria', label: 'Normalizar criterios', hint: 'Reformatea la lista CA-xx; tarea simple.', tier: 'light' },
  { key: 'code', label: 'Exploración de código', hint: 'Ciclo con herramientas, muchas vueltas: pesa en tokens.', tier: 'strong' },
  { key: 'scenarios', label: 'Generar escenarios', hint: 'Define la calidad de la matriz.', tier: 'strong' },
  { key: 'judge', label: 'Juez de cobertura', hint: 'Debe ser tan bueno como el generador (o mejor).', tier: 'strong' },
  { key: 'repair', label: 'Reparar escenarios débiles', hint: 'Genera solo los casos que faltan.', tier: 'strong' },
  { key: 'sections', label: 'Secciones generales', hint: 'Fuera de alcance, estrategia, limitaciones, supuestos.', tier: 'light' },
  { key: 'risks', label: 'Riesgos', hint: 'Un riesgo sustentado por corrida.', tier: 'light' },
  { key: 'qa_data', label: 'Consultas de datos QA', hint: 'Arma consultas SQL cortas.', tier: 'light' },
];

/** Vacío = el modelo elegido en la conexión de GitHub Models (comportamiento anterior). */
export type StageModels = Partial<Record<AiStage, string>>;

/** Modelo liviano recomendado; si la cuenta no lo tiene, el backend cae al de la conexión. */
export const LIGHT_MODEL = 'gpt-4o-mini';

export const DEFAULT_STAGE_MODELS: StageModels = {
  criteria: LIGHT_MODEL,
  sections: LIGHT_MODEL,
  risks: LIGHT_MODEL,
  qa_data: LIGHT_MODEL,
};

const STAGE_KEYS = new Set<string>(AI_STAGES.map((s) => s.key));

/** Normaliza lo guardado en BD: solo etapas conocidas y textos de modelo válidos. */
export function sanitizeStageModels(raw: unknown, base: StageModels = DEFAULT_STAGE_MODELS): StageModels {
  const result: StageModels = { ...base };
  if (raw && typeof raw === 'object') {
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (!STAGE_KEYS.has(key)) continue;
      const id = String(value ?? '').trim();
      result[key as AiStage] = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/.test(id) ? id : '';
    }
  }
  return result;
}

/**
 * Modelo a pedir para una etapa. Si ya se conoce el catálogo real de la cuenta y el modelo
 * configurado no está, se devuelve '' (usa el de la conexión). Sin catálogo se confía en el
 * respaldo del backend, que reintenta con el modelo de la conexión si el pedido falla.
 */
export function resolveStageModel(stage: AiStage | null, models: StageModels, available: readonly string[] | null): string {
  if (!stage) return '';
  const wanted = (models[stage] || '').trim();
  if (!wanted) return '';
  if (available && available.length && !available.some((id) => id.toLowerCase() === wanted.toLowerCase())) return '';
  return wanted;
}
