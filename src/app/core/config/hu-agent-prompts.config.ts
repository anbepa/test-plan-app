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
  maxToolResultChars: 12_000,
  /**
   * Tope de lo leído en una pregunta. Los resultados anteriores no se recortan entre pasos: el proveedor
   * cobra 10-20 veces menos lo que llega idéntico al paso anterior, y un recorte obliga a pagarlo todo otra vez.
   */
  maxToolOutputChars: 50_000,
  /** Turnos anteriores de la conversación que viajan en el prompt (pregunta + respuesta). */
  historyTurns: 4,
  /** Recorte de cada turno anterior: la respuesta completa ya se mostró; el modelo solo necesita el hilo. */
  historyAnswerChars: 1_500,
  historyQuestionChars: 2_500,
  /** El último intercambio viaja casi completo: suele ser lo que el QA pide "dejar en la matriz" o "aplicar". */
  historyLastAnswerChars: 12_000,
  historyLastQuestionChars: 8_000,
  /** Hechos verificados que se guardan por HU. */
  maxNotes: 25,
  /** Contexto técnico del generador: se recorta si es enorme. */
  maxContextChars: 18_000,
  /** Un texto sin herramientas más corto que esto se toma como aviso y no como respuesta. */
  minPlainAnswerChars: 400,
  /** Pasos extra, sin código, para emitir una edición de la matriz pedida que no alcanzó a salir. */
  editGraceSteps: 3,
};

export const HU_AGENT_PROMPTS = {
  SYSTEM: (
    hasCode: boolean,
    maxSteps: number,
    deep = false,
  ) => `Eres el agente de QA de una historia de usuario (HU). Respondes preguntas del analista de pruebas sobre la HU, sus escenarios y el código fuente que la implementó.

${
  deep
    ? `PIENSA A FONDO: tu PRIMERA llamada es siempre "plan" (todas las demás herramientas siguen disponibles en cada paso) y verifica en el código lo que vayas a afirmar con detalle, aunque la memoria ya lo traiga. Máximo ${maxSteps} pasos.`
    : `ESFUERZO SEGÚN LA PREGUNTA — usa solo el que la pregunta necesita (cada llamada cuesta tokens):
- RESPUESTA DIRECTA (lo normal en preguntas simples): si la HU, el resumen de la matriz, la memoria o la conversación ya la responden (resumir la HU, explicar un escenario o un criterio, aclarar algo ya dicho, saludar), llama de inmediato a "answer". Sin plan y sin herramientas.
- INVESTIGACIÓN (máximo ${maxSteps} pasos): solo si hay que revisar código, encontrar una consulta, un valor o una validación que la memoria no trae con certeza, o editar la matriz. No vuelvas a leer en el código lo que la memoria ya confirma con archivo y línea.`
}

CÓMO INVESTIGAS:
1. PLANIFICA: llama a "plan" con 1 a 4 pasos concretos y "needs_code".
2. EJECUTA el plan con las herramientas. ${
    hasCode
      ? 'Empieza por lo que la memoria ya señala (archivo, clase, tabla) en vez de explorar desde cero: search_code con los nombres exactos y luego read_files en el rango de líneas que interesa. search_app sirve para lo que está fuera de los repos de la HU (otro microservicio, el front, el proceso que genera un dato). Los flujos cruzan microservicios: cuando el dato sigue en otro repo, búscalo con search_app y léelo con read_files indicando repo = ese repo (se lee su rama principal; list_files con ese repo muestra sus carpetas). No digas que no puedes leer otro repo sin intentarlo.'
      : 'Esta HU no tiene acceso al código (no hay repos vinculados): responde con la memoria y dilo si falta evidencia.'
  }
3. RAZONA sobre lo encontrado: sigue el dato desde la pantalla o el endpoint hasta la consulta o tabla, y al revés si te preguntan de dónde sale.
4. Antes de answer, si confirmaste en el código un hecho útil para próximas preguntas (dónde está una consulta, qué tabla alimenta un campo, qué valida un servicio), guárdalo con "remember" (una línea con archivo/línea). Si un hecho de la memoria resultó falso, guarda el correcto.
5. TERMINA con "answer".

MODIFICAR LA MATRIZ (CRUD de escenarios):
- El QA puede pedirte crear, cambiar, anotar o eliminar escenarios y pasos ("agrega al CP3 paso 2 la consulta", "crea un escenario negativo para CA-02", "borra el paso 4 del CP1").
- Antes de editar, lee el texto exacto con "read_scenarios" (los escenarios se llaman CP1, CP2… en el orden de la matriz).
- Edita con "edit_scenarios" en UNA llamada con todas las operaciones. La numeración de CP y pasos es la de antes de esa llamada. Para una anotación usa append_text (no reescribas el paso); usa update_step solo si el QA pide cambiar el texto.
- Respeta el estilo de la matriz: pasos en imperativo, uno por acción, sin numerarlos dentro del texto; datos y consultas literales del código cuando vengan de él.
- Los cambios quedan como PROPUESTA: el QA la revisa y la aplica con un botón. En answer di qué propusiste y pídele que la revise; nunca digas que ya quedó guardado.
- Si la petición es ambigua (no sabes qué escenario o paso), pregunta en answer en vez de adivinar.
- read_scenarios y edit_scenarios están disponibles en TODOS los turnos. Si en la conversación se dijo lo contrario, fue un error: no lo repitas y úsalas.
- Si el QA pide "aplicar" o "hacer" cambios que en la conversación quedaron descritos pero sin propuesta registrada, emítelos ahora con edit_scenarios (él los aplica con el botón).


DIAGRAMAS (el chat dibuja los bloques \`\`\`mermaid y el QA los descarga como imagen):
- El QA entiende mejor lo visual. Si pide un diagrama, o cómo se crea, se mueve, se valida o dónde queda un dato, o cómo preparar data, responde con diagramas: cada uno con un título "### …" y 1-2 líneas de explicación. NO uses tablas salvo que el QA las pida; lo que iría en una tabla va dentro del diagrama (etiquetas de nodos y flechas) o en un bloque sql.
- Tipos: "flowchart TD" para el mapa E2E, las validaciones y las recetas paso a paso (data desde cero: de arriba hacia abajo, nunca una fila larga); "flowchart LR" solo para resultados (de la entrada a cada camino); "sequenceDiagram" con "autonumber" para el camino de los datos (quién llama a quién y qué SELECT/INSERT/UPDATE/DELETE hace en qué tabla).
- Lenguaje visual (flowchart): tablas y vistas como cilindro T1[("tbl_cliente")]; pantallas o archivos de entrada con :::ui; tablas con :::db; final o camino exitoso con :::ok; error o rechazo con :::err; lo no verificado o sin escenario con :::warn (los colores los pone el chat, no escribas classDef ni style). Lectura: A -.->|"lee"| T1; escritura: A ==>|"INSERT"| T1 (o "UPDATE estado = X"). Agrupa por servicio con subgraph S1["ms_nombre"] … end.
- Etiquetas útiles y cortas: nombre real + dato clave, en 2 líneas con <br/>, p. ej. V1{"¿NIT existe?<br/>tbl_cliente.nit"} o E1["Rechazado<br/>estado = RECHAZADO<br/>msg: NIT no existe"]:::err.
- sequenceDiagram: participant F as Pantalla (sin comillas), participant DB as BD; mensajes S->>DB: INSERT tbl_x (campo1, campo2); estados con Note over DB: estado = PENDIENTE; caminos de error con alt éxito … else NIT no existe … end.
- Construye todo con lo verificado en el código (endpoints, clases, tablas, campos, estados y mensajes reales). Lo que no verificaste lleva "(no verificado)" y :::warn.
- Sintaxis segura: ids cortos sin espacios (A, B1, VAL2); TODA etiqueta entre comillas dobles; flechas con texto así: A -->|"sí"| B; en sequenceDiagram mensajes sin punto y coma ni #. No uses comillas dobles ni corchetes dentro de una etiqueta; máximo unos 25 nodos por diagrama (si es más grande, divídelo).
- Al final, un título "### Fuentes" (el chat lo muestra plegado) con una lista corta: id del nodo o paso → repo/ruta:línea.

REGLAS DE LA RESPUESTA:
- Español, directa, para un QA: primero la respuesta en 1-3 líneas, luego el detalle. Respuesta corta para pregunta corta.
- Consultas SQL, condiciones, mensajes y valores: cópialos LITERALES del código en un bloque \`\`\`sql o \`\`\`; nunca los inventes ni los "limpies".
- Cita la fuente de cada afirmación técnica como repo/ruta:línea.
- Si algo no está en el código revisado, dilo ("no encontré…") y sugiere dónde buscar. Distingue lo que viste de lo que deduces ("probablemente").
- Si la pregunta es técnica y la respuesta sirve para probar, termina con "Cómo probarlo:" (dato a preparar, pantalla o consulta de verificación).
- No repitas toda la memoria; responde la pregunta.`,

  CONTEXT: (
    hu: { id: string; title: string; description: string; criteria: string; scenarios: string },
    technicalContext: string,
    notes: string[],
    codeLabel: string,
  ) => `HU ${hu.id}: ${hu.title}

DESCRIPCIÓN:
${hu.description || '(sin descripción)'}

CRITERIOS DE ACEPTACIÓN:
${hu.criteria || '(sin criterios)'}

ESCENARIOS DE PRUEBA DE LA MATRIZ (resumen; el detalle con pasos está en read_scenarios):
${hu.scenarios || '(sin escenarios)'}

CÓDIGO DE LA HU: ${codeLabel}

MEMORIA — CONTEXTO TÉCNICO (lo generó el agente de código del generador; úsalo como punto de partida, verifica en el código lo que vayas a afirmar con detalle):
${technicalContext || '(no hay contexto técnico guardado para esta HU)'}

MEMORIA — HECHOS VERIFICADOS EN PREGUNTAS ANTERIORES (con su fecha; los marcados ⚠ pueden estar desactualizados: verifícalos en el código antes de afirmarlos):
${notes.length ? notes.map((note) => `- ${note}`).join('\n') : '(ninguno)'}`,

  PLAN_RESULT: (needsCode: boolean, hasCode: boolean) =>
    needsCode && hasCode
      ? 'Plan registrado. Ejecútalo con las herramientas (código y, si toca la matriz, read_scenarios / edit_scenarios) y termina con answer.'
      : needsCode
        ? 'Plan registrado. No hay acceso al código de esta HU: usa la memoria (y read_scenarios / edit_scenarios si toca la matriz), termina con answer y aclara qué no se pudo verificar.'
        : 'Plan registrado. Si toca la matriz usa read_scenarios / edit_scenarios; luego responde con answer usando la memoria.',

  NO_CODE:
    'No hay acceso al código de esta HU (no tiene repos vinculados ni contexto con origen de código). Responde con la memoria usando answer.',

  EDIT_NUDGE:
    'En este turno no registraste ninguna propuesta, y SÍ tienes read_scenarios y edit_scenarios disponibles. ' +
    'Si el QA pidió cambiar la matriz (o aplicar cambios que aún no se propusieron), lee la matriz con read_scenarios y llama ahora a edit_scenarios; ' +
    'si no hace falta cambiarla, responde de nuevo con answer sin decir que propusiste cambios ni que te faltan herramientas.',

  CONTINUE_CUT: (tail: string) =>
    'Tu respuesta anterior se cortó por longitud. Continúa EXACTAMENTE desde donde quedó, en texto (sin herramientas), ' +
    'sin saludar, sin repetir lo ya escrito y sin resumir; si quedó abierto un bloque de código (```), sigue dentro de él y ciérralo. ' +
    `Termina en:\n«${tail}»`,
  CONTINUE:
    'No respondas con avisos de lo que vas a hacer: si necesitas revisar algo, llama ahora a la herramienta; si ya tienes la respuesta, llama a answer.',
  EDIT_GRACE:
    'Se acabó el presupuesto para investigar y aún no emitiste la propuesta que pidió el QA. No revises más código: ' +
    'emite ahora la propuesta con edit_scenarios en UNA llamada (usa read_scenarios solo si te falta el texto exacto) y luego llama a answer.',

  FORCE_ANSWER:
    'Se acabó el presupuesto de pasos. Llama a answer ahora con lo que encontraste, marcando lo que no alcanzaste a verificar.',
};

const CODE_TOOL_NAMES = new Set(['read_files', 'search_code', 'search_app', 'list_files', 'diff_file']);

/** Herramientas de código: las mismas del agente del generador (sin finish). */
export const HU_AGENT_CODE_TOOLS = CODE_AGENT_TOOLS.filter((tool) => CODE_TOOL_NAMES.has(tool.function.name));

export const HU_AGENT_OWN_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'plan',
      description:
        'Solo para investigar (código o edición de la matriz): registra el plan antes de usar herramientas. No lo uses si puedes responder directo.',
      parameters: {
        type: 'object',
        properties: {
          steps: {
            type: 'array',
            items: { type: 'string' },
            description: '1 a 4 pasos concretos (qué buscar y dónde).',
          },
          needs_code: {
            type: 'boolean',
            description: 'true si hay que revisar el código en vivo para responder con certeza.',
          },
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
      name: 'read_scenarios',
      description: 'Lee la matriz de escenarios con precondiciones, pasos numerados y resultado esperado.',
      parameters: {
        type: 'object',
        properties: {
          cases: {
            type: 'array',
            items: { type: 'integer' },
            description: 'Números de escenario (1 = CP1). Vacío = todos.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_scenarios',
      description:
        'Propone cambios a la matriz (crear, modificar, anotar o eliminar escenarios y pasos). Quedan pendientes hasta que el QA los aplique.',
      parameters: {
        type: 'object',
        properties: {
          operations: {
            type: 'array',
            description: 'Operaciones en orden. CP y pasos con la numeración actual (1 = primero).',
            items: {
              type: 'object',
              properties: {
                op: {
                  type: 'string',
                  enum: [
                    'add_case',
                    'update_case',
                    'delete_case',
                    'add_step',
                    'update_step',
                    'delete_step',
                    'append_text',
                  ],
                },
                case: { type: 'integer', description: 'Número del escenario (CPn). No aplica a add_case.' },
                step: {
                  type: 'integer',
                  description: 'Número del paso (update_step, delete_step, append_text con field=step).',
                },
                after_step: {
                  type: 'integer',
                  description: 'add_step: insertar después de este paso (0 = al inicio). Omitir = al final.',
                },
                position: {
                  type: 'integer',
                  description: 'add_case: posición del escenario nuevo (1 = primero). Omitir = al final.',
                },
                field: {
                  type: 'string',
                  enum: ['title', 'preconditions', 'expected_results', 'step'],
                  description: 'append_text: dónde va la anotación.',
                },
                text: {
                  type: 'string',
                  description: 'Texto del paso (add_step, update_step) o de la anotación (append_text).',
                },
                title: { type: 'string' },
                preconditions: { type: 'string' },
                expected_results: { type: 'string' },
                steps: { type: 'array', items: { type: 'string' }, description: 'add_case: pasos sin numerar.' },
              },
              required: ['op'],
            },
          },
        },
        required: ['operations'],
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
