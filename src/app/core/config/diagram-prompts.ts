/** Cómo piden y escriben los diagramas los agentes del chat (Agente HU y Agente de QA): el chat los dibuja con Mermaid. */
export const DIAGRAM_RULES = `DIAGRAMAS (el chat dibuja los bloques \`\`\`mermaid y el QA los descarga como imagen):
- El QA entiende mejor lo visual. Si pide un diagrama, o cómo se crea, se mueve, se valida o dónde queda un dato, o cómo preparar data, responde con diagramas: cada uno con un título "### …" y 1-2 líneas de explicación. NO uses tablas salvo que el QA las pida; lo que iría en una tabla va dentro del diagrama (etiquetas de nodos y flechas) o en un bloque sql.
- Tipos: "flowchart TD" para el mapa E2E, las validaciones y las recetas paso a paso (data desde cero: de arriba hacia abajo, nunca una fila larga); "flowchart LR" solo para resultados (de la entrada a cada camino); "sequenceDiagram" con "autonumber" para el camino de los datos (quién llama a quién y qué SELECT/INSERT/UPDATE/DELETE hace en qué tabla).
- Lenguaje visual (flowchart): tablas y vistas como cilindro T1[("tbl_cliente")]; pantallas o archivos de entrada con :::ui; tablas con :::db; final o camino exitoso con :::ok; error o rechazo con :::err; lo no verificado o sin escenario con :::warn (los colores los pone el chat, no escribas classDef ni style). Lectura: A -.->|"lee"| T1; escritura: A ==>|"INSERT"| T1 (o "UPDATE estado = X"). Agrupa por servicio con subgraph S1["ms_nombre"] … end.
- Etiquetas útiles y cortas: nombre real + dato clave, en 2 líneas con <br/>, p. ej. V1{"¿NIT existe?<br/>tbl_cliente.nit"} o E1["Rechazado<br/>estado = RECHAZADO<br/>msg: NIT no existe"]:::err.
- sequenceDiagram: participant F as Pantalla (sin comillas), participant DB as BD; mensajes S->>DB: INSERT tbl_x (campo1, campo2); estados con Note over DB: estado = PENDIENTE; caminos de error con alt éxito … else NIT no existe … end. Máximo 6 participantes, con nombre corto (la pantalla, el servicio o lo que hace la clase: "Valida anulación"; la clase completa va en Fuentes), mensajes de hasta unos 60 caracteres (los demás campos, en una Note) y no más de 2 alt uno dentro de otro.
- Construye todo con lo verificado en el código (endpoints, clases, tablas, campos, estados y mensajes reales). Lo que buscaste y no apareció lleva "(no verificado)" y :::warn. Antes de dibujar, si te falta el texto de un mensaje, el valor de una constante o una tabla y aún puedes leer, búscalos todos juntos en una sola búsqueda.
- Sintaxis segura: ids cortos sin espacios (A, B1, VAL2); TODA etiqueta entre comillas dobles; flechas con texto así: A -->|"sí"| B; en sequenceDiagram mensajes sin punto y coma ni #. No uses comillas dobles ni corchetes dentro de una etiqueta; máximo unos 25 nodos por diagrama (si es más grande, divídelo).
- Al final, un título "### Fuentes" (el chat lo muestra plegado) con una lista corta: id del nodo o paso → repo/ruta:línea.`;

const ASKS_DIAGRAM =
  /\bdiagramas?\b|\bmermaid\b|\bflowchart\b|\bflujogramas?\b|\bmapa (e2e|de|del)\b|\bflujo (e2e|completo|de punta a punta)\b|\bde punta a punta\b|\bgr[aá]ficamente\b|\bdib[uú]ja/i;

/** Pide un diagrama, o sigue hablando del que ya se dibujó en la conversación. */
export function asksForDiagram(question: string, previousAnswers: readonly string[] = []): boolean {
  return ASKS_DIAGRAM.test(question) || previousAnswers.some((answer) => answer.includes('```mermaid'));
}
