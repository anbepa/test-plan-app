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
  { key: 'criteria', label: 'Interpretar criterios', hint: 'Reformatea la lista CA-xx; tarea simple.', tier: 'light' },
  { key: 'code', label: 'Contexto de código', hint: 'Ciclo con herramientas, muchas vueltas: pesa en tokens.', tier: 'strong' },
  { key: 'scenarios', label: 'Generar escenarios', hint: 'Define la calidad de la matriz.', tier: 'strong' },
  { key: 'judge', label: 'Juez de cobertura', hint: 'Debe ser tan bueno como el generador (o mejor).', tier: 'strong' },
  { key: 'repair', label: 'Juez: reparar escenarios', hint: 'Genera solo los casos que faltan.', tier: 'strong' },
  { key: 'sections', label: 'Generar secciones generales del plan', hint: 'Fuera de alcance, estrategia, limitaciones, supuestos.', tier: 'light' },
  { key: 'risks', label: 'Generación de riesgos', hint: 'Un riesgo sustentado por corrida.', tier: 'light' },
  { key: 'qa_data', label: 'Consultas de datos QA', hint: 'Arma consultas SQL cortas.', tier: 'light' },
];

/**
 * Por etapa: '' = automático (etapas livianas: el modelo más barato que la cuenta realmente
 * tiene; etapas fuertes: el modelo de la conexión) o el id exacto elegido por la persona.
 */
export type StageModels = Partial<Record<AiStage, string>>;

/** Lo que se guarda por defecto: vacío = automático (usa la recomendación de abajo). */
export const DEFAULT_STAGE_MODELS: StageModels = {};

/**
 * Recomendación cuando la casilla queda en "Automático" (medida con el banco de 12 HU):
 * Sonnet donde se decide la calidad (código, escenarios, juez y reparación) y Haiku en las
 * tareas acotadas. Solo se usa si el modelo está en el catálogo real de la cuenta.
 */
export const RECOMMENDED_STAGE_MODELS: Readonly<Record<AiStage, string>> = {
  criteria: 'claude-haiku-5.5',
  code: 'claude-sonnet-5.5',
  scenarios: 'claude-sonnet-5.5',
  judge: 'claude-sonnet-5.5',
  repair: 'claude-sonnet-5.5',
  sections: 'claude-haiku-5.5',
  risks: 'claude-haiku-5.5',
  qa_data: 'claude-haiku-5.5',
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

/** Un modelo del catálogo real de la cuenta, con los metadatos que informa Copilot. */
export interface CatalogModel {
  id: string;
  displayName?: string;
  family?: string;
  category?: string;
  multiplier?: number;
  preview?: boolean;
  streaming?: boolean;
  tools?: boolean;
}

export interface ModelCatalog {
  models: CatalogModel[];
  /** Modelo elegido en la conexión de GitHub Models. */
  selectedModel: string | null;
  /** true solo si la lista vino de api.githubcopilot.com/models (no de la lista genérica de respaldo). */
  verified: boolean;
  error?: string;
}

export interface StageChoice {
  /** '' = no se pide modelo: el backend usa el de la conexión. */
  model: string;
  reason: string;
}

const LIGHT_NAME = /(mini|nano|flash|haiku|lite|small)/i;

function findModel(catalog: ModelCatalog, id: string | null | undefined): CatalogModel | undefined {
  const wanted = (id || '').toLowerCase();
  return wanted ? catalog.models.find((m) => m.id.toLowerCase() === wanted) : undefined;
}

/** Costo relativo: el multiplicador si lo informa Copilot; si no, un valor neutro según la categoría. */
function relativeCost(m: CatalogModel): number {
  if (typeof m.multiplier === 'number') return m.multiplier;
  if (m.category === 'lightweight') return 0.5;
  if (m.category === 'powerful') return 3;
  return 1;
}

/** El modelo claramente más barato que el de la conexión, o null si no hay uno (entonces se usa el de la conexión). */
export function pickLightModel(catalog: ModelCatalog): { model: CatalogModel; reason: string } | null {
  const connection = findModel(catalog, catalog.selectedModel);
  const connectionCost = connection ? relativeCost(connection) : null;
  const candidates = catalog.models
    .filter((m) => m.id.toLowerCase() !== (catalog.selectedModel || '').toLowerCase())
    .filter((m) => m.streaming !== false)
    .filter((m) => m.category === 'lightweight' || LIGHT_NAME.test(m.id) || LIGHT_NAME.test(m.displayName || ''))
    .filter((m) => connectionCost === null || relativeCost(m) < connectionCost || (m.category === 'lightweight' && connection?.category !== 'lightweight'))
    .sort((a, b) =>
      relativeCost(a) - relativeCost(b)
      || Number(!!a.preview) - Number(!!b.preview)
      || Number(b.category === 'lightweight') - Number(a.category === 'lightweight')
      || a.id.localeCompare(b.id));
  const model = candidates[0];
  if (!model) return null;
  const parts = [model.category ? `categoría ${model.category}` : '', typeof model.multiplier === 'number' ? `costo x${model.multiplier}` : '']
    .filter(Boolean).join(', ');
  return { model, reason: `el más liviano de tu cuenta${parts ? ` (${parts})` : ''}` };
}

/** Modelo a usar en una etapa y por qué. Nunca devuelve un modelo que no esté en el catálogo verificado. */
export function chooseStageModel(stage: AiStage | null, configured: StageModels, catalog: ModelCatalog | null): StageChoice {
  if (!stage) return { model: '', reason: 'sin etapa activa' };
  if (!catalog || !catalog.verified || !catalog.models.length) {
    return { model: '', reason: 'no se pudo verificar el catálogo de tu cuenta: se usa el modelo de la conexión' };
  }
  const wanted = (configured[stage] || '').trim();
  if (wanted) {
    const found = findModel(catalog, wanted);
    return found
      ? { model: found.id, reason: 'elegido en Parámetros' }
      : { model: '', reason: `"${wanted}" no está en tu cuenta: se usa el modelo de la conexión` };
  }
  const recommended = findModel(catalog, RECOMMENDED_STAGE_MODELS[stage]);
  if (recommended) return { model: recommended.id, reason: 'recomendado para esta etapa' };
  const def = AI_STAGES.find((s) => s.key === stage);
  if (def?.tier === 'light') {
    const light = pickLightModel(catalog);
    if (light) return { model: light.model.id, reason: light.reason };
    return { model: '', reason: 'tu cuenta no tiene uno claramente más barato: se usa el modelo de la conexión' };
  }
  return { model: '', reason: 'etapa que decide la calidad: modelo de la conexión' };
}

/** Quita los ids guardados que ya no existen en la cuenta. Devuelve lo limpio y lo que se quitó. */
export function cleanStageModels(models: StageModels, catalog: ModelCatalog | null): { models: StageModels; removed: string[] } {
  if (!catalog || !catalog.verified || !catalog.models.length) return { models, removed: [] };
  const cleaned: StageModels = { ...models };
  const removed: string[] = [];
  for (const stage of AI_STAGES) {
    const id = (models[stage.key] || '').trim();
    if (id && !findModel(catalog, id)) { cleaned[stage.key] = ''; removed.push(`${stage.label}: ${id}`); }
  }
  return { models: cleaned, removed };
}
