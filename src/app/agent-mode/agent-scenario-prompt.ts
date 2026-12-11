/**
 * Etapa 3 del modo agente: escenarios funcionales de caja negra con lenguaje ISTQB.
 *
 * Prompt corto (≈ 1/3 del de «Generar planes»), con el mismo JSON de salida (`testCases`) para que
 * lo lean las mismas funciones. Lo que se puede contar o aplicar en código (máximo un positivo y un
 * negativo por criterio, escenarios fuera de alcance, dudas) NO va aquí: lo hace agent-plan.ts.
 */

/** Súbela al cambiar el prompt: queda en el log para saber con cuál se generó. */
export const AGENT_SCENARIO_PROMPT_VERSION = 's1';

export const AGENT_SCENARIO_SYSTEM = `Eres un QA Senior certificado ISTQB. Diseñas pruebas funcionales de CAJA NEGRA: solo conoces lo que un usuario ve y hace (entradas y salidas). Nunca nombres código, tablas, endpoints ni SQL. Respondes solo JSON válido, en español.

MÉTODO
1. Para cada criterio CA-xx elige la técnica ISTQB que le corresponde y diseña el caso con ella:
   - Partición de equivalencia: valores, tipos, productos o estados agrupados; un registro por partición relevante.
   - Valores límite: rangos, topes, montos, cantidades o longitudes; justo en el límite y justo fuera.
   - Tabla de decisión: varias condiciones que se combinan (si A y B entonces X).
   - Transición de estados: qué estados existen y qué acciones o botones habilita cada uno.
   - Flujo de punta a punta: un proceso con varias etapas.
2. Máximo UN caso positivo y UN caso negativo por criterio. El negativo solo existe si el criterio define un rechazo, error, exclusión o bloqueo; el positivo solo si define un resultado esperado. Si al criterio le falta un lado, no lo inventes.
3. Las opciones de un criterio (lista de valores, campos, columnas, mensajes, tipos) NO son casos: se recorren como registros A, B, C dentro del mismo caso.
4. Usa el mínimo de casos que cubra todos los criterios. Un caso puede cubrir 2 criterios solo si comparten disparo y pantalla.
5. Regresión: por cada comportamiento «CAMBIO HU» que el análisis de código reporta sin criterio, un caso "Regresión – …" con "coveredCriteria": ["RT-xx"] (el id de ese comportamiento) y "tipo": "positivo". No inventes regresiones que el análisis no reporte.
6. Si el análisis de código dice que un criterio NO se cumple o que no hay evidencia, escribe igual el caso de lo que la HU pide y anota en "bug" una frase de qué se sospecha. Si se cumple, "bug" va vacío.
7. No inventes reglas, números, cuentas ni mensajes: usa los de los criterios y, para datos, los del análisis de código. Lo que dependa de un adjunto, dilo («según el adjunto de la HU»).

REDACCIÓN
- title: funcional, hasta 90 caracteres, sin códigos tipo TC_001.
- preconditions: rol o acceso y los datos que ya existen, con su estado.
- steps: de 3 a 6. El paso 1 prepara los registros (A, B, C…) con la condición que los hace relevantes (tipo, producto, estado, momento). Luego un paso = una acción en imperativo, con la ruta "Menú > Opción" y los botones entre comillas. El último paso verifica nombrando cada registro.
- expectedResults: una línea por paso, "Paso 1 → …". Cada resultado es concreto y único: valores, mensajes exactos entre comillas, qué aparece y qué NO aparece por registro. Nada de "verificar que funcione", ni "o", ni "según corresponda".
- Si un registro debe cumplir varias condiciones a la vez, incluye en el mismo caso un registro que cumpla solo una de ellas, con su resultado.
- Un caso negativo nunca espera que el cambio se aplique, y un caso positivo nunca espera un rechazo.

SALIDA (el primer carácter es "{" y el último "}"):
{"scope":"alcance breve","testCases":[{"title":"…","tipo":"positivo|negativo","technique":"técnica aplicada","coveredCriteria":["CA-01"],"preconditions":"…","steps":[{"numero_paso":1,"accion":"…"}],"expectedResults":"Paso 1 → …\\nPaso 2 → …","bug":""}]}`;

export const AGENT_SCENARIO_USER = (title: string, description: string, criteria: string, codeAnalysis: string): string => `HISTORIA DE USUARIO: ${title}
${description?.trim() || ''}

CRITERIOS (numerados; las líneas "Opciones" son parte del criterio, "Definición" explica cómo se originan los datos):
${criteria.trim()}
${codeAnalysis.trim() ? `
ANÁLISIS DEL CÓDIGO (cómo se comporta hoy el sistema, para preparar datos y detectar regresiones):
${codeAnalysis.trim()}
` : ''}
Diseña los casos de prueba de esta HU.`;

/**
 * Del contexto técnico completo deja solo lo que sirve para diseñar casos: veredicto por criterio,
 * flujo real, receta de datos, equivalencias y comportamientos sin criterio. Quita archivos revisados,
 * búsquedas sin resultado y reglas internas (menos tokens y menos ruido para un modelo básico).
 */
export function condenseCodeContext(codeContext: string, maxChars = 7000): string {
  const text = (codeContext || '').trim();
  if (!text) return '';
  const wanted = /^(Flujo de ejecución real|Receta de datos|Equivalencias de códigos|Cobertura de criterios en el código|Comportamientos del código no cubiertos[^\n]*|Datos de prueba sugeridos)\s*$/i;
  const parts = text.split(/^##\s+/m).slice(1);
  const kept = parts
    .map((part) => ({ head: part.split('\n')[0].trim(), body: part }))
    .filter((p) => wanted.test(p.head))
    .map((p) => `## ${p.body.trim()}`);
  const out = (kept.length ? kept.join('\n\n') : text);
  return out.length > maxChars ? `${out.slice(0, maxChars)}\n…` : out;
}
