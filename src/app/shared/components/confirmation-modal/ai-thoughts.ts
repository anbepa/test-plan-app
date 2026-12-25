/** Fase del razonamiento de la IA que muestra la ventana de avance. */
export interface ThoughtPhase {
  id: string;
  label: string;
  done: boolean;
  thoughts: string[];
}

/** Traducciones rápidas inglés → español: algunos modelos razonan en inglés. */
const TRANSLATIONS: [RegExp, string][] = [
  [/\bwe need to\b/gi, 'necesitamos'],
  [/\bwe('ll| will) (also )?/gi, 'se '],
  [/\bwe must\b/gi, 'debemos'],
  [/\bwe should\b/gi, 'debemos'],
  [/\bwe can\b/gi, 'podemos'],
  [/\bwe have\b/gi, 'tenemos'],
  [/\bwe\b/gi, 'se'],
  [/\bgenerate\b/gi, 'generar'],
  [/\bgenerating\b/gi, 'generando'],
  [/\bat least\b/gi, 'al menos'],
  [/\btest cases?\b/gi, 'casos de prueba'],
  [/\btest\b/gi, 'prueba'],
  [/\bcases?\b/gi, 'casos'],
  [/\bconsider(ing)?\b/gi, 'considerando'],
  [/\btechnique\b/gi, 'técnica'],
  [/\bvalid\b/gi, 'válido'],
  [/\binvalid\b/gi, 'inválido'],
  [/\bboundary\b/gi, 'límite'],
  [/\berror\b/gi, 'error'],
  [/\bsuccess\b/gi, 'éxito'],
  [/\bempty\b/gi, 'vacío'],
  [/\buser(name)?\b/gi, 'usuario'],
  [/\bpassword\b/gi, 'contraseña'],
  [/\bscenarios?\b/gi, 'escenarios'],
  [/\bcombination\b/gi, 'combinación'],
  [/\bidentify\b/gi, 'identificar'],
  [/\bidentifying\b/gi, 'identificando'],
  [/\bclasses\b/gi, 'clases'],
  [/\beach\b/gi, 'cada'],
  [/\bavoid(ing)?\b/gi, 'evitar'],
  [/\bunrealistic\b/gi, 'irrealistas'],
  [/\blimits?\b/gi, 'límites'],
  [/\binvent(ing)?\b/gi, 'inventar'],
  [/\bbut\b/gi, 'pero'],
  [/\balso\b/gi, 'también'],
  [/\bso\b/gi, 'así que'],
  [/\band\b/gi, 'y'],
  [/\bfor\b/gi, 'para'],
  [/\bthat\b/gi, 'que'],
  [/\bthe\b/gi, 'el/la'],
  [/\bis\b/gi, 'es'],
  [/\bany\b/gi, 'cualquier'],
  [/\bcomplexity\b/gi, 'complejidad'],
  [/\blow\b/gi, 'baja'],
  [/\bmedium\b/gi, 'media'],
  [/\bhigh\b/gi, 'alta'],
  [/\bvery\b/gi, 'muy'],
  [/\bEquivalent Partitioning\b/gi, 'Partición Equivalente'],
  [/\bBoundary Value Analysis\b/gi, 'Análisis de Valores Límite'],
  [/\bDecision Table\b/gi, 'Tabla de Decisión'],
  [/\bState Transition\b/gi, 'Transición de Estado'],
  [/\bvalidation\b/gi, 'validación'],
  [/\bsystem\b/gi, 'sistema'],
  [/\bdisplay\b/gi, 'mostrar'],
  [/\bshould\b/gi, 'debería'],
  [/\bif\b/gi, 'si'],
  [/\bnot\b/gi, 'no'],
  [/\bregistered\b/gi, 'registrado'],
  [/\bfield\b/gi, 'campo'],
  [/\binput\b/gi, 'entrada'],
  [/\boutput\b/gi, 'salida'],
  [/\brequirement\b/gi, 'requerimiento'],
  [/\banalyzing\b/gi, 'analizando'],
  [/\bcreating\b/gi, 'creando'],
  [/\bdesigning\b/gi, 'diseñando'],
  [/\bmapping\b/gi, 'mapeando'],
  [/\bcoverage\b/gi, 'cobertura'],
  [/\bchecking\b/gi, 'verificando'],
  [/\bneeds\b/gi, 'necesita'],
  [/\bmust\b/gi, 'debe'],
  [/\bwill\b/gi, 'va a'],
  [/\bis like\b/gi, 'es similar a'],
  [/\blike\b/gi, 'como'],
  [/\bspecial characters?\b/gi, 'caracteres especiales'],
  [/\bnot allowed\b/gi, 'no permitidos'],
  [/\ballowed\b/gi, 'permitidos'],
  [/\bcase insensitive\b/gi, 'ignora mayúsculas/minúsculas'],
  [/\binsensitive\b/gi, 'ignora mayúsculas/minúsculas'],
  [/\bcase sensitive\b/gi, 'distingue mayúsculas/minúsculas'],
  [/\buppercase\b/gi, 'mayúsculas'],
  [/\blowercase\b/gi, 'minúsculas'],
  [/\bvs\.?\b/gi, 'contra'],
];

/** Frases en las que el modelo habla de su propio trabajo: no aportan al usuario. */
const TRIVIAL = [
  'debo',
  'voy a',
  'necesito',
  'clasific',
  'analizar',
  'generar',
  'instrucción',
  'actuales son',
  'identificaré',
  'login usuario',
];

const translate = (text: string): string =>
  TRANSLATIONS.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), text);

/** Quita viñetas, numeración y prefijos como "Regla 1:". */
const clean = (line: string): string =>
  line
    .replace(/^[-*#>\d.)+\s]+/, '')
    .replace(/^(regla|ca|criterio)[\s-]*\d+\s*[:-]?\s*/i, '')
    .trim();

/** Últimas tres ideas del razonamiento, sin lo trivial ni la descripción de la HU repetida. */
export function latestThoughts(reasoning: string, huDescription = ''): string[] {
  const lines = reasoning.split(/[.\n]+/).map((line) => line.trim());
  const description = huDescription.toLowerCase();
  const thoughts: string[] = [];
  for (const line of lines) {
    const lower = line.toLowerCase();
    if (TRIVIAL.some((phrase) => lower.includes(phrase))) continue;
    if (description && lower.includes(description)) continue;
    const thought = clean(line);
    if (thought.length > 5 && thought.length < 180 && !thoughts.includes(thought)) thoughts.push(translate(thought));
  }
  // La última línea se está escribiendo: se muestra para que se note la actividad.
  const last = lines.at(-1) ?? '';
  const writing = clean(last);
  if (last.length > 2 && last.length < 180 && writing.length > 2 && !thoughts.includes(writing)) thoughts.push(writing);
  return thoughts.slice(-3);
}

/** Reparte las ideas en fases; las que siempre aparecen avanzan según cuánto lleva escrito el modelo. */
export function thoughtPhases(thoughts: string[], reasoningLength: number): ThoughtPhase[] {
  const about = (topic: RegExp): string[] => thoughts.filter((thought) => topic.test(thought));
  const requirements = about(/historia|usuario|requerimiento|funcionalidad|objetivo/i);
  const setup = about(/precondición|entorno|ambiente|estado inicial|configura/i);
  const data = about(/dato|valor|data|input|entrada|parámetro/i).slice(-2);
  const risks = about(/riesgo|error|excepción|fallo|peligro|seguridad/i).slice(-2);
  const phases: (ThoughtPhase & { isOptional?: boolean })[] = [
    {
      id: 'requisitos',
      label: 'Análisis de Requisitos',
      done: reasoningLength > 150,
      thoughts: requirements.length ? requirements : thoughts.slice(0, 1),
    },
    {
      id: 'precondiciones',
      label: 'Precondiciones y Entorno',
      done: reasoningLength > 400,
      thoughts: setup,
      isOptional: true,
    },
    {
      id: 'reglas',
      label: 'Reglas de Negocio',
      done: reasoningLength > 600,
      thoughts: about(/regla|condición|límite|validación|negocio|campo/i),
    },
    { id: 'datos', label: 'Estrategia de Datos', done: false, thoughts: data, isOptional: true },
    { id: 'riesgos', label: 'Análisis de Riesgos', done: false, thoughts: risks, isOptional: true },
  ];
  return phases.filter((phase) => !phase.isOptional || phase.thoughts.length);
}
