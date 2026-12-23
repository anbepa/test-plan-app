/** Prompts de escenarios: generar y refinar la matriz de una HU. */
import type { ContextSource } from '@domain/models/code-agent.model';
import {
  buildCodeContextBlock,
  buildNumberedCriteriaBlock,
  CASE_FIELD_RULES,
  criteriaCodeBlock,
} from './prompts-code-context';

/** Con criterios ya interpretados (CA-xx), cada uno tiene su escenario propio. */
/** Definición de cada sección general para que la IA no mezcle su contenido. */

function criteriaOnlyGenerationPrompt(
  description: string,
  acceptanceCriteria: string,
  technique: string,
  userRequest: string,
  codeContext: string = '',
  cacheFriendly: boolean = false,
): string {
  const codeBlock = criteriaCodeBlock(codeContext);
  const DATA = `HISTORIA DE USUARIO:
${description}

CRITERIOS DE ACEPTACIÓN:
${acceptanceCriteria}

TÉCNICA PREFERIDA: ${technique || 'Automática'} (si no aplica, usa partición equivalente, valor límite o tabla de decisión).

INSTRUCCIÓN DEL ANALISTA (prioridad alta; no puede inventar requisitos ni dejar criterios sin cubrir):
${userRequest?.trim() || 'Ninguna.'}
${codeBlock}
`;
  const RULES = `REGLAS (criteriaMap): cada criterio verificable es una regla CA-01, CA-02… en su orden; si ya vienen numerados (CA-xx), usa esos ids tal cual. Ejemplos y variantes dentro de un criterio no son reglas nuevas. Títulos, notas, contexto, definiciones y referencias no son reglas. Si una regla es excepción de otra, márcala con "exceptionOf".

MATRIZ:
1. Cantidad: 1 positivo que combina todas las clases válidas (registros A, B, C… en preconditions) + 1 negativo por cada regla de rechazo + 1 por cada requisito no funcional${codeBlock ? ' + los de código (Regresión / Posible bug)' : ''}. Nada más.
2. Por criterio, máximo dos escenarios: el positivo (uno solo para todos los criterios que se prueban en la misma pantalla o flujo) y, solo si el criterio rechaza algo con un mensaje que la HU escribe, uno negativo con ese mensaje literal. Mostrar, filtrar o excluir registros no es un rechazo: se verifica dentro del positivo.
3. Cada CA aparece en "coveredCriteria" de algún escenario que de verdad lo verifica.
4. No funcional: volumen y tiempo exactos de la HU, sin inventar límites.
5. Ningún registro espera en un caso un resultado y en otro el contrario. No inventes NIT, montos, fechas exactas, usuarios, pantallas ni mensajes.

${CASE_FIELD_RULES}

Antes de responder, verifica: cobertura de todos los CA, la cantidad de la regla 1, las fórmulas de cada campo${codeBlock ? ', que cada hallazgo del código quedó anotado o como escenario' : ''} y que ningún caso quede a medias.

SALIDA: solo JSON válido, sin markdown.
{"scope":"alcance breve","criteriaMap":[{"id":"CA-01","rule":"regla breve"}],"testCases":[{"title":"Verificar … (Positivo)","preconditions":"Usuario con … + existen …","steps":[{"numero_paso":1,"accion":"Ingresar a …"}],"expectedResults":"El sistema …","coveredCriteria":["CA-01"],"tipo":"positivo","technique":"técnica aplicada"${codeBlock ? ',"executionLayer":"pantalla","technicalReference":""' : ''}}]}
`;
  return cacheFriendly
    ? `Actúa como QA Senior. Diseña la matriz de casos de prueba de esta HU, ejecutable por una persona funcional. Todo en español.

${RULES}
DATOS DE ESTA HU:

${DATA}
Responde solo con el JSON descrito en SALIDA.
`
    : `Actúa como QA Senior. Diseña la matriz de casos de prueba de esta HU, ejecutable por una persona funcional. Todo en español.

${DATA}${RULES}`;
}

/** Refinamiento en "Solo criterios": el contexto del analista manda; se conserva lo correcto y la cobertura. */
function criteriaOnlyRefinePrompt(
  originalRequirements: string,
  currentCases: string,
  userRequest: string,
  technique: string,
): string {
  return `
Actúa como QA Senior. Refina la matriz de casos de prueba de esta HU aplicando el contexto del analista. Todo en español.

CONTEXTO DEL ANALISTA — PRIORIDAD MÁXIMA:
${userRequest?.trim() || 'No se indicó contexto: revisa la matriz y corrige solo cobertura, duplicados o redacción.'}

QUÉ SIGNIFICA CADA INDICACIÓN (aplícala aunque cambie casos que estaban bien):
   - "Solo happy path": deja solo el camino exitoso; quita los casos negativos y, dentro de cada caso, los registros que no deben aparecer o que se rechazan.
   - "Casos negativos": agrega casos o registros de rechazo, exclusión o error que la HU define, sin quitar los existentes.
   - "Validaciones de frontera": agrega registros en el límite y justo por fuera de cada límite explícito de la HU.
   - "Datos inválidos": agrega registros con datos que la HU indica como no válidos y su rechazo.
   - "Flujo alternativo": agrega los caminos alternos que la HU define.
   - "Creación de ruta crítica": deja solo los 2 a 4 casos del flujo principal de mayor impacto para el negocio, en el orden en que se ejecutan de punta a punta; elimina los demás.
   - "Solo N escenarios": la matriz final tiene exactamente N casos; une los afines antes de quitar.

REQUISITOS ORIGINALES (HU y criterios):
${originalRequirements}

CASOS ACTUALES:
${currentCases}

TÉCNICA PREFERIDA: ${technique || 'Automática'}

CÓMO APLICAR EL CONTEXTO:
1. El contexto del analista define qué cambiar: enfoque, cantidad, prioridad, tipo de casos, detalle, exclusiones o datos a usar. Aplícalo completo y de forma visible en la matriz resultante.
2. Si pide una cantidad exacta, enfoque o tipo (p. ej. "solo 5 escenarios", "solo happy path", "casos negativos", "ruta crítica"), la matriz final lo cumple exactamente, aunque haya que unir, quitar o agregar casos.
3. Si el contexto contradice un requisito, conserva el requisito y aplica solo la parte compatible; no inventes comportamientos.
4. Lo que el contexto no toca se conserva igual; pero si la indicación cambia el enfoque o el alcance (happy path, ruta crítica, solo N), aplica ese cambio a toda la matriz.
5. Mantén la cobertura: cada criterio sigue verificado en algún caso, salvo que el contexto reduzca el alcance (solo happy path, ruta crítica, solo N escenarios, excluir algo); ahí manda el analista.
6. Si después de aplicar el contexto la matriz queda igual a la actual, no lo aplicaste: corrígelo.

REGLAS DE LOS CASOS (las mismas de la generación):
- Cada regla tiene al menos un caso que la verifique, como máximo uno positivo y uno negativo, y solo cuando aplican; un caso agrupa reglas solo si se verifican con la misma acción en la misma pantalla, consulta, reporte o proceso, cada una con su verificación propia; máximo 3 reglas por caso. Variantes y valores de una lista van como registros (A, B, C…) del mismo caso.
- Si una regla es excepción de otra, un caso las cruza con un registro que cae en la excepción y otro equivalente que no.
- Negativos o alternos solo si la HU o el analista los piden; no inventes límites ni rechazos.
${CASE_FIELD_RULES}
- Sin inventar NIT, montos, fechas exactas, usuarios, pantallas ni mensajes.

AUTOCHEQUEO ANTES DE RESPONDER:
- El contexto del analista quedó aplicado completo y "changeSummary" lo describe; si no cambiaste nada, revisa de nuevo la indicación.
- Cada id de "criteriaMap" aparece en algún "coveredCriteria" (salvo exclusión pedida por el analista).
- Cada caso tiene un resultado esperado breve y observable, sin datos inventados ni resultados opuestos entre casos.
- Devuelve la matriz completa (también los casos que no cambiaron) y nunca dejes un caso a medias.

SALIDA: solo JSON válido, sin markdown; el primer carácter es "{" y el último "}".
{
  "changeSummary": "Qué cambiaste para aplicar el contexto (casos quitados, unidos, agregados o registros eliminados)",
  "criteriaMap": [
    {"id": "CA-01", "rule": "Resumen breve de la regla"}
  ],
  "testCases": [
    {
      "title": "Descripción clara del escenario",
      "preconditions": "Condiciones previas necesarias",
      "steps": [
        {"numero_paso": 1, "accion": "Acción específica"}
      ],
      "expectedResults": "Resultado observable (mensaje exacto, estado o dato por registro)",
      "coveredCriteria": ["CA-01"],
      "technique": "Técnica realmente aplicada"
    }
  ]
}
`;
}

export const DIRECT_GENERATION_PROMPT = (
  description: string,
  acceptanceCriteria: string,
  technique: string = 'Automática',
  userRequest: string = '',
  codeContext: string = '',
  contextSource: ContextSource = 'criteria',
  cacheFriendly: boolean = false,
): string =>
  contextSource === 'criteria'
    ? criteriaOnlyGenerationPrompt(description, acceptanceCriteria, technique, userRequest, '', cacheFriendly)
    : contextSource === 'criteria-code' && codeContext.trim()
      ? criteriaOnlyGenerationPrompt(
          description,
          acceptanceCriteria,
          technique,
          userRequest,
          codeContext,
          cacheFriendly,
        )
      : `
Actúa como QA Senior especializado en diseño de pruebas. Genera una matriz suficiente, trazable y sin redundancias. Todo el contenido de salida debe estar en español.

FECHA DE HOY: ${new Date().toISOString().slice(0, 10)} (solo para decidir si algo es vigente o vencido; no escribas fechas exactas en los escenarios: usa fechas relativas al corte o al evento).

HISTORIA DE USUARIO:
${description}

CRITERIOS DE ACEPTACIÓN — PUEDEN ESTAR DESORDENADOS:
${acceptanceCriteria?.trim() ? acceptanceCriteria : 'No proporcionados: deriva las reglas atómicas del contexto técnico del código.'}

TÉCNICA SOLICITADA:
${technique || 'Automática'}

INSTRUCCIÓN ESPECÍFICA DEL ANALISTA — PRIORIDAD ALTA:
${userRequest?.trim() || 'No se proporcionó una instrucción adicional.'}
${buildNumberedCriteriaBlock(acceptanceCriteria, codeContext, contextSource)}${buildCodeContextBlock(codeContext, contextSource)}
JERARQUÍA DE INSTRUCCIONES:
1. Aplica primero la instrucción específica del analista cuando exista.
2. La instrucción puede definir enfoque, cantidad, prioridad, exclusiones, detalle o tipos de escenarios.
3. La instrucción no puede inventar ni contradecir requisitos funcionales de la HU o los criterios.
4. Si una parte contradice los requisitos, aplica únicamente la parte compatible.
5. Usa exclusivamente la HU y los criterios como fuente funcional.
6. Considera la técnica del formulario como PREFERENCIA INICIAL, no como imposición absoluta.
7. Evalúa cada regla y usa la técnica que realmente corresponda según su estructura.
8. Mantén la técnica seleccionada donde sea aplicable; compleméntala con otras cuando no cubra todo.
9. Si la técnica seleccionada no aplica a ningún criterio, sustitúyela internamente por la adecuada.
10. No fuerces límites, particiones, decisiones o estados inexistentes para cumplir la selección.
11. Si userRequest está vacío, continúa sin asumir instrucciones adicionales.
12. La prioridad del analista no autoriza omitir cobertura obligatoria ni alterar el JSON.

NORMALIZACIÓN INTERNA OBLIGATORIA:
1. Lee el contenido completo, sin asumir que el orden recibido representa el flujo.
2. Si los criterios ya vienen numerados (líneas "- **CA-xx**"), esa ES la normalización: usa esos ids y textos en "criteriaMap" tal cual, sin renumerar, dividir ni fusionar; las líneas "Opciones" son particiones del criterio de arriba, y "Resumen" e "Interpretación" no son criterios. Si no vienen numerados, separa internamente cada regla atómica y asígnale CA-01, CA-02, CA-03, etc.
3. Para cada regla identifica, cuando exista: condición, acción, resultado, dato, límite, estado, dependencia, excepción y texto exacto.
4. Une duplicados semánticos, pero conserva diferencias de condición, resultado o restricción.
5. Relaciona reglas dependientes aunque estén separadas en el texto.
6. Detecta contradicciones y ambigüedades. No elijas una interpretación arbitraria: crea casos solo para lo comprobable y registra el supuesto mínimo en preconditions cuando sea imprescindible.
7. No alteres la intención funcional al reorganizar los criterios.

SELECCIÓN ADAPTATIVA DE TÉCNICA — OBLIGATORIA:
1. Clasifica internamente cada regla atómica según su estructura, no solo por la técnica del formulario.
2. Usa Partición Equivalente para clases válidas/inválidas, tipos de datos, opciones y reglas de aceptación.
3. Usa Análisis de Valor Límite únicamente para mínimos, máximos, rangos, fechas, tamaños, cantidades o cardinalidades explícitas.
4. Usa Tabla de Decisión cuando varias condiciones o combinaciones produzcan acciones o resultados distintos.
5. Usa Pruebas de Transición de Estados cuando existan estados, eventos, cambios o restricciones dependientes del estado.
6. Usa escenarios funcionales para secuencias sin estructura suficiente para las técnicas anteriores.
7. La técnica del formulario es la técnica inicial preferida y debe conservarse en los criterios compatibles.
8. Combina técnicas cuando distintos criterios necesiten tratamientos diferentes.
9. Sustituye internamente la técnica seleccionada solo en criterios donde sea inaplicable o insuficiente.
10. Elige el conjunto mínimo de técnicas que logre cobertura real y evite redundancias.

APLICACIÓN DE TÉCNICAS:
- Partición equivalente: representa cada clase relevante una vez, salvo que otra combinación cambie el resultado.
- Valores límite: prueba debajo, en y encima del límite cuando esos puntos sean válidos y estén sustentados.
- Tabla de decisión: cubre reglas y combinaciones materialmente distintas; elimina combinaciones imposibles o equivalentes.
- Transición de estados: cubre transiciones válidas clave, inválidas relevantes y restricciones dependientes del estado.
- No fuerces límites, estados, particiones o combinaciones que no estén respaldados por la entrada.

DISEÑO DE COBERTURA:
1. Cubre cada regla atómica con al menos un caso que la ejecute y verifique explícitamente.
2. Añade enfoque positivo, negativo, alterno o de borde solamente cuando aplique.
3. Si una regla contiene varias subcondiciones independientes, crea los casos necesarios para verificarlas.
4. Para visibilidad, habilitación o aparición condicional, cubre la condición que la activa y la que no la activa.
5. Para secuencias obligatorias, cubre el flujo válido y una ruptura relevante de la secuencia.
6. Para cardinalidad, cubre el valor permitido y el incumplimiento más representativo; usa bordes si hay límite explícito.
7. Para formularios, no impongas un caso por campo: crea casos por validación o partición funcional relevante.
8. Para bifurcaciones, no generes automáticamente 2^M casos. Usa tabla de decisión y cubre combinaciones que cambien resultados, riesgos o reglas.
9. Prioriza reglas de negocio, validaciones, integraciones y datos sobre navegación cosmética.
10. El número de casos se deriva de las reglas y particiones, no de cuotas fijas.

VALIDACIÓN EN HASTA 3 PASADAS INTERNAS:
- Pasada 1 — Solicitud y extracción: verifica userRequest, reglas atómicas y técnica adecuada por regla.
- Pasada 2 — Cobertura: mapea casos, criterios y técnicas; agrega lo faltante o corrige técnicas forzadas.
- Pasada 3 — Calidad: elimina duplicados, casos artificiales y resultados no ejercitados.
- Detén el proceso antes si una pasada completa no detecta omisiones.
- No muestres estas pasadas ni razonamiento interno en la respuesta.

PRESUPUESTO DE SALIDA — OBLIGATORIO:
1. Dispones de un presupuesto limitado de tokens. Un JSON truncado es inservible y se descarta por completo.
2. La cobertura NO se recorta para ahorrar espacio: si los criterios vienen numerados (CA-xx), cada uno queda cubierto en algún escenario, también los últimos de la lista. Para que quepan, recorta la redacción, nunca los casos.
3. Antes de escribir, estima el espacio. Si es justo: acorta title, preconditions y expectedResults y une registros en el flujo existente. Nunca dejes un CA sin cubrir.
4. Solo si los criterios NO vienen numerados y aun así no cabe todo, agrupa reglas afines en un caso combinado antes que omitirlas, priorizando: a) reglas de negocio y validaciones con resultado observable; b) datos, formatos, límites y habilitación; c) alternos, errores y recuperación; d) navegación y textos cosméticos.
5. Nunca dejes un caso a medias: termina cada caso y cierra el JSON.
6. Si tuviste que agrupar cobertura por espacio, indícalo brevemente al final de "scope". En "scope" no cuentes criterios: descríbelos.

TRAZABILIDAD — OBLIGATORIA:
1. Usa los identificadores CA-01, CA-02, ... asignados en la normalización interna.
2. En cada caso, lista en "coveredCriteria" los identificadores que ese caso ejecuta y verifica realmente en sus pasos.
3. No incluyas un criterio que solo se mencione en expectedResults sin ejercitarse en los pasos.
4. En "technique" indica la técnica realmente aplicada al caso, no la solicitada en el formulario si difiere.
5. En "criteriaMap" enumera cada identificador con el texto resumido de la regla, para permitir la auditoría.
6. Todo criterio de "criteriaMap" debe aparecer al menos una vez en algún "coveredCriteria", salvo que no sea comprobable.

REGLAS DE CALIDAD:
- Si el CA de un caso trae una línea "Interpretación" (duda del funcional), preconditions de ese caso INICIA con "⚠ Duda sin resolver: <duda en pocas palabras>; confirmar con el funcional." (o "⚠ Duda del criterio resuelta con el código: …" si el contexto técnico la resolvió), también en el modo solo criterios. Sin esa línea, el caso está incompleto.
- Título claro, sin identificadores técnicos como TC_001.
- Entre 4 y 10 pasos por flujo: los de preparación de datos cuentan, porque son los que más cuestan al ejecutor.
- Pasos concretos, ejecutables y ordenados.
- Cada escenario recorre un flujo funcional completo y verifica todos los CA que ese flujo toca.
- El resultado esperado debe ser observable, específico y corresponder a acciones ejecutadas.
- No declares como validado algo mencionado únicamente en expectedResults.
- Conserva textos, etiquetas, mensajes, columnas y formatos exactos solo cuando la entrada los defina.
- title <= 90 caracteres, preconditions <= 180 y expectedResults <= 280 (incluida la evidencia) siempre que no se pierda precisión.

SALIDA:
- Devuelve exclusivamente JSON válido; sin markdown, comentarios, prefijos ni sufijos.
- El primer carácter debe ser "{" y el último "}".
- Usa exactamente esta estructura para mantener compatibilidad:
{
  "scope": "Alcance breve de lo cubierto",
  "criteriaMap": [
    {"id": "CA-01", "rule": "Resumen breve de la regla atómica"}
  ],
  "testCases": [
    {
      "title": "Flujo principal – Descripción funcional del flujo",
      "preconditions": "Condiciones previas necesarias",
      "steps": [
        {"numero_paso": 1, "accion": "Acción específica"}
      ],
      "expectedResults": "Resultado esperado concreto",
      "coveredCriteria": ["CA-01"],
      "technique": "Técnica realmente aplicada"
    }
  ]
}
`;

export const DIRECT_REFINE_PROMPT = (
  originalRequirements: string,
  currentCases: string,
  userRequest: string,
  technique: string = 'Automática',
  codeContext: string = '',
  contextSource: ContextSource = 'criteria',
): string =>
  contextSource === 'criteria' || !codeContext.trim()
    ? criteriaOnlyRefinePrompt(originalRequirements, currentCases, userRequest, technique)
    : `
Actúa como QA Senior especializado en refinamiento de matrices. Todo el contenido de salida debe estar en español.

INSTRUCCIÓN DEL ANALISTA:
${userRequest?.trim() || 'No se proporcionó una instrucción adicional.'}

REQUISITOS ORIGINALES:
${originalRequirements}
${buildCodeContextBlock(codeContext, contextSource)}
CASOS ACTUALES:
${currentCases}

TÉCNICA SOLICITADA:
${technique || 'Automática'}

PRIORIDADES:
1. Aplica la instrucción del analista sin violar los requisitos originales.
2. Los requisitos originales son la única fuente funcional; no inventes comportamientos.
3. La técnica del formulario orienta el refinamiento, pero la estructura de cada criterio determina la técnica final.
4. Conserva los casos correctos que no necesiten cambios.
5. Modifica, agrega o elimina únicamente lo necesario.
6. Si la instrucción contradice los requisitos, conserva el requisito y aplica solo la parte compatible.

NORMALIZACIÓN Y CONTROL:
1. Reordena internamente los requisitos por reglas atómicas aunque lleguen desordenados.
2. Identifica condiciones, resultados, límites, estados, dependencias, excepciones y duplicados.
3. Revisa los casos actuales contra cada regla atómica.
4. No confundas una mención en expectedResults con una regla realmente ejecutada en los pasos.
5. No elimines cobertura existente salvo que el analista lo pida o sea duplicada, artificial o contradictoria.

SELECCIÓN ADAPTATIVA DE TÉCNICA — OBLIGATORIA:
1. Considera la técnica del formulario como preferencia inicial, no como imposición absoluta.
2. Reevalúa cada regla original y cada caso actual para determinar la técnica realmente aplicable.
3. Conserva la técnica seleccionada en criterios compatibles.
4. Usa Partición Equivalente para clases válidas/inválidas, tipos de datos, opciones y reglas de aceptación.
5. Usa Análisis de Valor Límite solo cuando existan límites explícitos de rango, fecha, tamaño, cantidad o cardinalidad.
6. Usa Tabla de Decisión cuando combinaciones de condiciones produzcan acciones o resultados diferentes.
7. Usa Transición de Estados cuando existan estados, eventos, cambios o restricciones por estado.
8. Usa escenarios funcionales cuando ninguna técnica estructural aplique naturalmente.
9. Combina técnicas si los criterios requieren tratamientos distintos.
10. Sustituye la técnica seleccionada únicamente donde sea inaplicable o insuficiente.
11. No fuerces una técnica ni inventes límites, estados, particiones o combinaciones.
12. En tablas de decisión cubre combinaciones que cambien resultados, no el producto cartesiano completo.

COBERTURA:
- Cada regla atómica aplicable debe quedar ejecutada y verificada por al menos un caso.
- Agrega positivos, negativos, alternos y bordes solo cuando correspondan.
- Cubre activación y no activación de comportamientos condicionales.
- Cubre secuencias obligatorias y una ruptura relevante cuando aplique.
- Deduplica por intención, condición probada y resultado, no solo por similitud del título.
- El total de casos debe responder a la cobertura real, no a una cuota mínima fija.

VALIDACIÓN EN HASTA 3 PASADAS INTERNAS:
- Pasada 1: verifica la solicitud, las reglas y la técnica adecuada para cada criterio.
- Pasada 2: detecta reglas sin cobertura, técnicas forzadas o cobertura perdida durante el refinamiento.
- Pasada 3: elimina duplicados, contradicciones, ruido y resultados no ejercitados.
- Detente antes si no aparecen omisiones nuevas.
- No muestres análisis, mapeos ni razonamiento interno.

PRESUPUESTO DE SALIDA — OBLIGATORIO:
1. Dispones de un presupuesto limitado de tokens. Un JSON truncado es inservible y se descarta por completo.
2. Debes devolver la matriz completa, incluidos los casos que no cambian; por eso el espacio es crítico.
3. Si el conjunto no cabe, prioriza en este orden:
   a) Reglas de negocio y validaciones con resultado observable.
   b) Restricciones de datos, formatos, límites y condiciones de habilitación.
   c) Flujos alternos, errores y recuperación.
   d) Navegación, textos informativos y verificaciones cosméticas.
4. Antes de omitir cobertura, fusiona casos redundantes o afines de la misma prioridad.
5. Nunca dejes un caso a medias: prefiere menos casos completos que muchos incompletos.
6. Sé conciso al reescribir; no infles textos que ya eran correctos.

TRAZABILIDAD — OBLIGATORIA:
1. Reasigna identificadores CA-01, CA-02, ... a las reglas atómicas de los requisitos originales.
2. En cada caso, lista en "coveredCriteria" los identificadores que ese caso ejecuta y verifica realmente en sus pasos.
3. No incluyas un criterio que solo se mencione en expectedResults sin ejercitarse en los pasos.
4. En "technique" indica la técnica realmente aplicada al caso, no la solicitada si difiere.
5. En "criteriaMap" enumera cada identificador con el texto resumido de la regla.
6. Usa el mapa para verificar que el refinamiento no perdió cobertura respecto a los casos actuales.

CALIDAD:
- Título claro sin IDs técnicos.
- Entre 2 y 5 pasos; 6 únicamente para una secuencia crítica.
- Pasos accionables y resultados observables.
- Una intención principal por caso y como máximo una validación secundaria relacionada.
- title <= 90 caracteres, preconditions <= 180 y expectedResults <= 180 si no se pierde precisión.

SALIDA:
Devuelve exclusivamente JSON válido, sin markdown, comentarios ni texto adicional:
{
  "criteriaMap": [
    {"id": "CA-01", "rule": "Resumen breve de la regla atómica"}
  ],
  "testCases": [
    {
      "title": "Descripción clara del escenario",
      "preconditions": "Condiciones previas necesarias",
      "steps": [
        {"numero_paso": 1, "accion": "Acción específica"}
      ],
      "expectedResults": "Resultado esperado concreto",
      "coveredCriteria": ["CA-01"],
      "technique": "Técnica realmente aplicada"
    }
  ]
}
`;
