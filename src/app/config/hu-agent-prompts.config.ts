import { CODE_AGENT_TOOLS } from './code-agent-prompts.config';

/**
 * Agente de preguntas de la HU (pantalla "Ver escenarios de prueba").
 * Responde dudas del QA sobre la HU y el código que la implementó: de dónde salen
 * los datos, qué consulta se usa, qué valida cada criterio, por qué falla un caso.
 */
export const HU_AGENT_BUDGET = {
  /** Pasos del ciclo (plan + herramientas + respuesta). */
  maxSteps: 8,
  maxDurationMs: 180_000,
  maxToolResultChars: 16_000,
  maxToolOutputChars: 60_000,
  /** Turnos anteriores de la conversación que viajan en el prompt (pregunta + respuesta). */
  historyTurns: 6,
  /** Hechos verificados que se guardan por HU. */
  maxNotes: 25,
  /** Contexto técnico del generador: se recorta si es enorme. */
  maxContextChars: 18_000,
  /** Un texto sin herramientas más corto que esto se toma como aviso y no como respuesta. */
  minPlainAnswerChars: 400,
};

export const HU_AGENT_PROMPTS = {
  SYSTEM: (hasCode: boolean, maxSteps: number) => `Eres el agente de QA de una historia de usuario (HU). Respondes preguntas del analista de pruebas sobre la HU, sus escenarios y el código fuente que la implementó.

CÓMO TRABAJAS (ciclo autónomo, máximo ${maxSteps} pasos):
1. PLANIFICA: llama primero a "plan" con 1 a 4 pasos concretos y "needs_code". Pon needs_code=false solo si la MEMORIA (contexto técnico, hechos verificados, conversación) ya responde con certeza; si la pregunta pide una consulta SQL, un archivo, un valor, una validación o "de dónde sale" un dato, revisa el código.
2. EJECUTA el plan con las herramientas. ${hasCode
    ? 'Empieza por lo que la memoria ya señala (archivo, clase, tabla) en vez de explorar desde cero: search_code con los nombres exactos y luego read_files en el rango de líneas que interesa. search_app sirve para lo que está fuera de los repos de la HU (otro microservicio, el front, el proceso que genera un dato).'
    : 'Esta HU no tiene acceso al código (no hay repos vinculados): responde con la memoria y dilo si falta evidencia.'}
3. RAZONA sobre lo encontrado: sigue el dato desde la pantalla o el endpoint hasta la consulta o tabla, y al revés si te preguntan de dónde sale.
4. Cuando confirmes un hecho útil para próximas preguntas (dónde está una consulta, qué tabla alimenta un campo, qué valida un servicio), guárdalo con "remember" (una línea con archivo/línea).
5. TERMINA con "answer".

REGLAS DE LA RESPUESTA:
- Español, directa, para un QA: primero la respuesta en 1-3 líneas, luego el detalle.
- Consultas SQL, condiciones, mensajes y valores: cópialos LITERALES del código en un bloque \`\`\`sql o \`\`\`; nunca los inventes ni los "limpies".
- Cita la fuente de cada afirmación técnica como repo/ruta:línea.
- Si algo no está en el código revisado, dilo ("no encontré…") y sugiere dónde buscar. Distingue lo que viste de lo que deduces ("probablemente").
- Si la respuesta sirve para probar, termina con "Cómo probarlo:" (dato a preparar, pantalla o consulta de verificación).
- No repitas toda la memoria; responde la pregunta.`,

  CONTEXT: (hu: { id: string; title: string; description: string; criteria: string; scenarios: string },
    technicalContext: string, notes: string[], codeLabel: string) => `HU ${hu.id}: ${hu.title}

DESCRIPCIÓN:
${hu.description || '(sin descripción)'}

CRITERIOS DE ACEPTACIÓN:
${hu.criteria || '(sin criterios)'}

ESCENARIOS DE PRUEBA DE LA MATRIZ:
${hu.scenarios || '(sin escenarios)'}

CÓDIGO DE LA HU: ${codeLabel}

MEMORIA — CONTEXTO TÉCNICO (lo generó el agente de código del generador; úsalo como punto de partida, verifica en el código lo que vayas a afirmar con detalle):
${technicalContext || '(no hay contexto técnico guardado para esta HU)'}

MEMORIA — HECHOS VERIFICADOS EN PREGUNTAS ANTERIORES:
${notes.length ? notes.map((note) => `- ${note}`).join('\n') : '(ninguno)'}`,

  PLAN_RESULT: (needsCode: boolean, hasCode: boolean) => needsCode && hasCode
    ? 'Plan registrado. Ejecútalo con las herramientas de código y termina con answer.'
    : needsCode
      ? 'Plan registrado. No hay acceso al código de esta HU: responde con la memoria usando answer y aclara qué no se pudo verificar.'
      : 'Plan registrado. Responde ahora con answer usando la memoria.',

  NO_CODE: 'No hay acceso al código de esta HU (no tiene repos vinculados ni contexto con origen de código). Responde con la memoria usando answer.',

  CONTINUE: 'No respondas con avisos de lo que vas a hacer: si necesitas revisar algo, llama ahora a la herramienta; si ya tienes la respuesta, llama a answer.',
  FORCE_ANSWER: 'Se acabó el presupuesto de pasos. Llama a answer ahora con lo que encontraste, marcando lo que no alcanzaste a verificar.',
};

const CODE_TOOL_NAMES = new Set(['read_files', 'search_code', 'search_app', 'list_files', 'diff_file']);

/** Herramientas de código: las mismas del agente del generador (sin finish). */
export const HU_AGENT_CODE_TOOLS = CODE_AGENT_TOOLS.filter((tool: any) => CODE_TOOL_NAMES.has(tool.function.name));

export const HU_AGENT_OWN_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'plan',
      description: 'Registra el plan antes de actuar: pasos concretos y si hace falta revisar el código.',
      parameters: {
        type: 'object',
        properties: {
          steps: { type: 'array', items: { type: 'string' }, description: '1 a 4 pasos concretos (qué buscar y dónde).' },
          needs_code: { type: 'boolean', description: 'true si hay que revisar el código en vivo para responder con certeza.' },
        },
        required: ['steps', 'needs_code'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'remember',
      description: 'Guarda en la memoria de la HU un hecho verificado en el código, útil para próximas preguntas.',
      parameters: {
        type: 'object',
        properties: { fact: { type: 'string', description: 'Una línea: el hecho y su fuente (repo/ruta:línea).' } },
        required: ['fact'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'answer',
      description: 'Entrega la respuesta final al QA y termina.',
      parameters: {
        type: 'object',
        properties: {
          answer: { type: 'string', description: 'Respuesta en markdown con las reglas indicadas.' },
          sources: { type: 'array', items: { type: 'string' }, description: 'Archivos consultados (repo/ruta:línea).' },
        },
        required: ['answer'],
      },
    },
  },
];

export const HU_AGENT_CODE_TOOL_NAMES = CODE_TOOL_NAMES;
