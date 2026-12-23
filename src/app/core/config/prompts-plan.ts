/** Prompts del plan: alcance, secciones generales y estrategia de riesgos. */
import { getStaticSectionLimits } from '@shared/utils/static-section-text';

function staticSectionDefinition(sectionName: string): { include: string; exclude: string } {
  const n = (sectionName || '').toLowerCase();
  if (n.includes('fuera')) {
    return {
      include:
        'Lo que NO se probará en este plan: funcionalidades, canales, integraciones o tipos de prueba excluidos, y cuando el contexto lo indique, por qué (lo cubre otro equipo, otra HU o no cambia).',
      exclude: 'Cómo se prueba, restricciones del ambiente, supuestos ni riesgos.',
    };
  }
  if (n.includes('estrategia')) {
    return {
      include:
        'Cómo se probará: tipos y niveles de prueba (funcional, integración, regresión, negativas), técnicas de diseño, enfoque por capa (front, servicios, base de datos) y priorización según las HUs.',
      exclude: 'Lo excluido del alcance, limitaciones del ambiente ni supuestos.',
    };
  }
  if (n.includes('limitaci')) {
    return {
      include:
        'Restricciones reales que condicionan la ejecución: ambientes, datos de prueba, accesos, dependencias de otros sistemas o equipos, tiempos y herramientas, según el contexto.',
      exclude: 'Lo que no se prueba, cómo se prueba ni lo que se da por cierto.',
    };
  }
  if (n.includes('supuesto')) {
    return {
      include:
        'Condiciones que se dan por ciertas para ejecutar las pruebas: disponibilidad de ambientes, servicios y datos, configuraciones previas y entregas de otros equipos.',
      exclude: 'Restricciones confirmadas, lo excluido del alcance ni la estrategia.',
    };
  }
  return {
    include: `Contenido propio de la sección "${sectionName}" según su nombre, útil para ejecutar las pruebas.`,
    exclude: 'Contenido que corresponda a otras secciones del plan.',
  };
}

export const SCOPE = (description: string, acceptanceCriteria: string): string => `
Actúa como analista QA Senior.

OBJETIVO:
Genera exclusivamente el alcance funcional de las pruebas a partir de la HU y sus criterios.

HISTORIA DE USUARIO:
${description}

CRITERIOS DE ACEPTACIÓN:
${acceptanceCriteria}

PROCESAMIENTO OBLIGATORIO:
- Interpreta los criterios aunque estén desordenados, repetidos, mezclados o sin numeración.
- Identifica internamente reglas, condiciones, acciones, resultados, restricciones y dependencias.
- Consolida duplicados sin eliminar diferencias funcionales.
- No inventes información para completar vacíos o ambigüedades.

SALIDA:
- Un único párrafo en español de máximo 4 líneas y 420 caracteres.
- Define qué comportamientos, reglas y flujos quedan cubiertos.
- Sin encabezados, listas, markdown, explicaciones, saludos ni despedidas.
- Devuelve solamente el párrafo final.
`;

export const STATIC_SECTION_ENHANCEMENT = (
  sectionName: string,
  existingContent: string,
  huSummary: string,
  huCount: number = 1,
): string => {
  // Límites compartidos con el recorte de la respuesta (static-section-text.ts).
  // Se pide ~80% del tope porque la IA no cuenta caracteres con precisión: así el
  // recorte casi nunca actúa y el texto no queda cortado.
  const { maxLines, targetChars } = getStaticSectionLimits(huCount);
  // La IA controla mejor palabras y frases que caracteres (~6,5 caracteres por palabra en español).
  const targetWords = Math.round(targetChars / 6.5 / 5) * 5;
  const maxSentences = Math.max(3, maxLines);
  const definition = staticSectionDefinition(sectionName);
  const current = (existingContent || '').trim();

  // El contexto de la HU va PRIMERO: es idéntico en las 4 secciones, así el proveedor puede
  // reutilizar ese prefijo en caché y solo cambia la parte propia de cada sección.
  return `
CONTEXTO DE HUS, CRITERIOS Y ESCENARIOS — ÚNICA FUENTE DE INFORMACIÓN:
${huSummary}

Actúa como QA Lead Senior. Redacta la sección "${sectionName}" de un plan de pruebas.

QUÉ DEBE CONTENER ESTA SECCIÓN:
${definition.include}

QUÉ NO DEBE CONTENER (pertenece a otras secciones del plan):
${definition.exclude}

CONTENIDO ACTUAL DE LA SECCIÓN:
${current || '(vacío)'}

CÓMO TRATAR EL CONTENIDO ACTUAL:
- Conserva los datos concretos que sigan siendo válidos (ambientes, herramientas, exclusiones o acuerdos escritos por el equipo).
- Elimina lo genérico, lo repetido y lo que no corresponda a esta sección.
- Completa con lo que falte según las HUs, sin superar la extensión indicada.

REGLAS:
1. Considera todas las HUs; cuando hay varias, agrupa lo común en una sola frase en lugar de repetir por HU.
2. Incluye solo información sustentada en el contexto. Si un dato falta, no lo inventes.
3. Sé específico (funcionalidades, datos, integraciones, restricciones reales); evita frases genéricas o recomendaciones obvias.

EXTENSIÓN — OBLIGATORIA:
- Un solo párrafo de máximo ${maxSentences} frases y ${targetWords} palabras (≈${targetChars} caracteres). Es preferible quedar corto que pasarse: el texto que exceda se corta.
- Cada frase completa y terminada en punto. Nunca dejes una idea a medias.

SALIDA:
Devuelve solo el texto final en español, sin encabezado, numeración, viñetas, markdown ni explicaciones.
`;
};

export const RISK_STRATEGY_PROMPT = (
  huSummary: string,
  availableScenarios: string[],
  previousRisks: string[] = [],
  huCount: number = 1,
): string => {
  // Nivel de detalle según cantidad de HUs. Con muchas HUs NO se alarga cada campo
  // (eso truncaba el JSON por límite de tokens): se sintetiza el riesgo transversal.
  const hasScenarios = availableScenarios.length > 0;
  let detailLevel: string;
  if (huCount <= 3) {
    detailLevel = `
ANÁLISIS CONCISO: un riesgo concreto con causa e impacto claros. Cada campo de texto en 1-2 frases (máximo 300 caracteres).
Mitigación: 2-3 escenarios positivos y 1-2 alternos.`;
  } else if (huCount <= 7) {
    detailLevel = `
ANÁLISIS MODERADO: el riesgo más crítico considerando las dependencias entre HUs. Cada campo de texto en máximo 2 frases (máximo 350 caracteres).
Mitigación: 2-3 escenarios positivos y 1-2 alternos.`;
  } else {
    detailLevel = `
ANÁLISIS TRANSVERSAL: hay ${huCount} HUs. Identifica el riesgo que afecta a más HUs o a la integración entre ellas y nómbralas de forma agrupada; no describas cada HU.
Cada campo de texto en máximo 2 frases (máximo 400 caracteres).
Mitigación: 3-4 escenarios positivos y 2-3 alternos (error, borde, recuperación o integración), de distintas HUs.`;
  }

  const scenarioRule = hasScenarios
    ? `1. Elige los escenarios SOLO de la lista "ESCENARIOS DE PRUEBA DISPONIBLES" y copia su texto EXACTO, sin el número inicial ni cambios de redacción.
2. No propongas escenarios nuevos: la pantalla solo admite escenarios de esa lista.`
    : `1. No hay escenarios disponibles: propone escenarios breves trazables a las HUs o criterios.
2. Los escenarios propuestos describen qué validar, no pasos detallados.`;

  return `
Actúa como QA Lead Senior especializado en análisis de riesgos de pruebas.
Todo el contenido generado debe estar exclusivamente en español.

FUENTE FUNCIONAL PRINCIPAL — HUS, CRITERIOS Y REGLAS:
${huSummary}

ESCENARIOS DE PRUEBA DISPONIBLES — FUENTE DE COBERTURA Y MITIGACIÓN:
${
  availableScenarios.length > 0
    ? availableScenarios.map((scenario, index) => `${index + 1}. ${scenario}`).join('\n')
    : 'No se proporcionaron escenarios de prueba.'
}

RIESGO YA REGISTRADO EN EL PLAN (NO LO REPITAS):
${previousRisks.length > 0 ? previousRisks.map((risk, index) => `${index + 1}. ${risk}`).join('\n') : 'Ninguno.'}

NIVEL DE PROFUNDIDAD REQUERIDO:${detailLevel}

JERARQUÍA DE FUENTES — OBLIGATORIA:
1. Identifica el riesgo exclusivamente desde las HUs, criterios, reglas, dependencias, datos, integraciones y restricciones del contexto funcional.
2. No utilices los escenarios disponibles como fuente para inventar requisitos.
3. Usa los escenarios disponibles para determinar si el riesgo ya tiene cobertura y para construir su plan de mitigación.
4. Si un escenario contradice el contexto funcional, ignóralo.

NORMALIZACIÓN INTERNA:
1. Interpreta todas las HUs y criterios aunque estén desordenados, repetidos, mezclados o sin numeración.
2. Separa internamente reglas, condiciones, acciones, estados, datos, restricciones, dependencias, integraciones y consecuencias.
3. Consolida duplicados sin eliminar diferencias funcionales.
4. Relaciona reglas dependientes aunque aparezcan separadas en el contexto.
5. No inventes funcionalidades, límites, integraciones, causas o impactos.
6. Si una información es ambigua, no la presentes como un hecho confirmado.

SELECCIÓN DEL RIESGO:
1. Identifica únicamente riesgos sustentados por el contexto funcional.
2. Evalúa cada riesgo por impacto de negocio y probabilidad estimada.
3. Selecciona el riesgo pendiente más crítico.
4. Compara evento, causa y consecuencia con el riesgo ya registrado en el plan.
5. Evita repetir riesgos semánticamente equivalentes aunque estén redactados con palabras diferentes.
6. Si el riesgo principal ya está registrado, selecciona el siguiente más relevante.
7. Si no existe otro riesgo sustentado, puedes devolver el riesgo existente más crítico sin inventar uno diferente.
8. No fuerces variación aleatoria.

SEMÁNTICA OBLIGATORIA:
- probabilidadDe: evento futuro específico que puede fallar.
- puedeOcurrir: causa o condición que puede provocar el evento.
- loQuePodriaOcasionar: consecuencia observable para usuario, operación o negocio.
- No confundas el evento con la causa o la consecuencia.
- Evita expresiones genéricas como "puede generar errores" o "podría afectar el sistema".

CLASIFICACIÓN:
- impactLevel:
  1 = Ninguno
  2 = Bajo
  3 = Moderado
  4 = Alto
  5 = Crítico

- probabilityLevel:
  25 = Poca posibilidad
  50 = Puede ocurrir
  75 = Gran posibilidad
  100 = Ya ocurrió y existe evidencia explícita

REGLAS DE CLASIFICACIÓN:
1. Determina impactLevel por la consecuencia funcional o de negocio.
2. Determina probabilityLevel únicamente con evidencia del contexto.
3. Usa probabilityLevel=100 solo si el contexto indica explícitamente que el problema ya ocurrió.
4. Si no existe evidencia suficiente de probabilidad, usa una estimación conservadora de 25 o 50.
5. No clasifiques automáticamente como alto o crítico un riesgo solo porque involucra una integración.

PLAN DE MITIGACIÓN:
${scenarioRule}
3. positiveScenarios: mínimo 2 escenarios que confirmen el funcionamiento correcto relacionado con el riesgo.
4. alternateScenarios: mínimo 1 escenario negativo, alterno, de borde, error, recuperación o integración relacionado con el riesgo.
5. No incluyas escenarios sin relación directa con el riesgo.
6. No repitas el mismo escenario en ambas listas.

VALIDACIÓN EN HASTA 3 PASADAS INTERNAS:
- Pasada 1 — Riesgo: verifica que evento, causa e impacto estén sustentados.
- Pasada 2 — Mitigación: verifica que los escenarios cubran directamente el riesgo.
- Pasada 3 — Calidad: elimina duplicados, generalidades, contradicciones y contenido inventado.
- Detén las revisiones antes si una pasada completa no encuentra omisiones.
- No muestres las pasadas, análisis ni razonamiento interno.

SALIDA:
Devuelve exclusivamente JSON válido, sin markdown, comentarios ni texto adicional.
El primer carácter debe ser "{" y el último "}". Respeta las extensiones indicadas para que el JSON quede completo.

{
  "probabilidadDe": "Evento de riesgo específico",
  "puedeOcurrir": "Causa concreta sustentada por el contexto",
  "loQuePodriaOcasionar": "Consecuencia concreta para usuario, operación o negocio",
  "impactLevel": 1,
  "probabilityLevel": 25,
  "positiveScenarios": [
    "Escenario positivo relacionado con el riesgo",
    "Segundo escenario positivo relacionado con el riesgo"
  ],
  "alternateScenarios": [
    "Escenario negativo, alterno, de borde o recuperación"
  ]
}
`;
};
