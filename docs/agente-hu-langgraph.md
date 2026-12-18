# Agente HU sobre LangGraph.js: plan, pruebas y resultados

Rama `feature/35535_optimizarAngular`. Commit del cambio: `feat(agente-hu): ciclo del agente HU sobre LangGraph.js`.

## 1. Qué cambió

Antes, el agente HU era un ciclo hecho a mano (`HuAgentRunner`, unas 900 líneas con un `for` gigante).
Ahora el ciclo es un **grafo de LangGraph.js**, la librería estándar del mercado para agentes con herramientas.
LangGraph mantiene el estado, decide el siguiente paso, pone el límite de pasos y permite cancelar.

Para quien usa la app no cambia nada: la pantalla, el servicio (`hu-agent.service.ts`) y la interfaz `HuAgentRunner.ask(...)` son las mismas.
La lógica del agente se conserva igual: prompts, presupuesto, propuestas a la matriz, memoria, avisos al modelo y continuación de respuestas largas.

| Archivo | Rol |
|---|---|
| `src/app/core/ai/hu-agent-graph.ts` | El grafo: estado tipado, nodos, rutas y la función `runHuAgentGraph`. |
| `src/app/core/ai/gateway-chat-model.ts` | `GatewayChatModel`: modelo de chat de LangChain sobre los proveedores actuales (DeepSeek y GitHub Models). |
| `src/app/core/ai/hu-agent-runner.ts` | Tipos, utilidades puras y la fachada `HuAgentRunner`, que carga el grafo bajo demanda. |
| `src/app/core/ai/hu-agent-graph.spec.ts` | 8 pruebas nuevas del adaptador y del grafo. |
| `tools/hu-agent-eval/` | Evaluación real contra un despliegue: 19 preguntas. |

## 2. Arquitectura

```mermaid
flowchart LR
  START((inicio)) --> agent
  agent -- "pidió herramientas" --> tools
  agent -- "respondió en texto" --> text
  agent -- "respuesta larga cortada" --> continue_answer
  agent -- "terminó / cancelado" --> END((fin))
  tools -- "falta responder" --> agent
  tools -- "answer aceptado" --> END
  text -- "aviso al modelo" --> agent
  text -- "texto aceptado" --> END
  continue_answer --> END
```

Qué hace cada nodo:

- **agent**: llama al modelo con el historial compactado. Controla el presupuesto (pasos y tiempo), los pasos extra para terminar una edición de la matriz y la respuesta obligada (`forceTool: answer`). Va enviando a la pantalla el progreso y el borrador.
- **tools**: ejecuta `plan`, `remember`, `read_scenarios`, `edit_scenarios`, `answer` y las lecturas de código (`search_code`, `read_files`, `search_app`, `list_files`, `diff_file`).
- **text**: el modelo respondió sin herramienta. Si anunció un cambio sin hacerlo, o dijo que la propuesta existe cuando no, se le avisa y vuelve al agente. Si no, se acepta su texto.
- **continue_answer**: si la respuesta se cortó por tokens o por tiempo, pide continuarla (hasta 2 veces) y une las partes.

## 3. Buenas prácticas aplicadas

| Práctica | Cómo quedó |
|---|---|
| Estado explícito y tipado | `Annotation.Root` con reductores: los mensajes se acumulan y el resto se reemplaza. No hay variables sueltas. |
| Ciclo con tope | `recursionLimit` = 2 × (8 pasos + 1 + 3 pasos de gracia) + 4. Si el modelo nunca responde, el grafo termina con una respuesta de respaldo y nunca se queda en un ciclo. |
| Cancelación real | `AbortController` conectado al botón **Detener**: corta la llamada en curso al modelo, sin esperar a que termine. |
| Dependencias por configuración | El modelo, el acceso al código y la cancelación viajan en `config.configurable`. El grafo se compila una sola vez y es puro, así que se puede probar con un modelo falso. |
| Eventos de UI desacoplados | `config.writer` + `streamMode: ['custom', 'values']`: progreso, borrador, plan y herramientas llegan a la pantalla en vivo. |
| Modelo intercambiable | `GatewayChatModel` extiende `BaseChatModel`. Mañana se puede usar `ChatOpenAI`, `ChatAnthropic`, etc. sin tocar el grafo. |
| Llamadas reenviadas idénticas | Las llamadas a herramientas del proveedor se guardan tal cual (`provider_tool_calls`), también las cortadas. El razonamiento de DeepSeek (`reasoning_content`) se conserva. |
| Uso de tokens estándar | `usage_metadata` con `cache_read`, así el contador de tokens y caché de la pantalla sigue funcionando. |
| Lecturas de código en paralelo | Las lecturas del mismo paso se ejecutan a la vez (máximo 3) y los resultados se entregan en el orden pedido. |
| Carga bajo demanda | LangGraph va en un archivo aparte (`hu-agent-graph`, 307 KB comprimido) que solo se descarga al preguntar al agente. La carga inicial de la app no creció (sigue en 646 KB). |
| Versiones fijas | `@langchain/langgraph 1.7.7` y `@langchain/core 1.5.2` con versión exacta. `npm audit` no muestra vulnerabilidades nuevas. |
| Sin servidor nuevo | Todo corre en el navegador y Vercel solo hace de proxy al modelo, igual que antes. Sirve en el plan gratis. |

## 4. Pruebas

### 4.1 Unitarias (Karma, `ng test`)

**Regresión del ciclo anterior: 33 pruebas, todas pasan sobre el grafo nuevo** (`hu-agent-runner.spec.ts`, sin cambiar ni una línea). Cubren:
planificación; uso de memoria sin abrir el código; lectura de código; HU sin código; código que no abre; presupuesto agotado; aviso si anuncia un cambio sin hacerlo; propuesta CRUD; edición inválida; propuesta no registrada; pasos de gracia; modo rápido; borrador en vivo y tokens en caché; compactación; recorte del historial; hechos repetidos y vencidos (⚠ verificar); cancelación; continuación de respuestas largas.

**Nuevas: 8 pruebas** (`hu-agent-graph.spec.ts`):

1. Conversión ida y vuelta de mensajes sin perder llamadas ni razonamiento.
2. Llamada con JSON cortado: queda como inválida pero se reenvía igual, y la respuesta se marca como cortada (`length`).
3. Uso de tokens con caché.
4. Herramientas, herramienta obligada y streaming llegan al proveedor.
5. El grafo tiene los 4 nodos.
6. 5 lecturas de código: como máximo 3 a la vez, resultados en orden, más rápido que en serie.
7. Cancelar corta la llamada en curso y devuelve `null` en menos de 1,5 s.
8. Un modelo que nunca responde no deja el agente en un ciclo.

Suite completa: **167 pruebas, 1 falla**. La que falla es `TestCaseRefinerComponent should create`, que ya fallaba antes porque necesita las variables de Supabase.

### 4.2 Evaluación real (`tools/hu-agent-eval`)

Corre en el navegador contra un despliegue, con la HU 8104789 y el usuario de pruebas.
Antes de cada pregunta limpia el chat y descarta las propuestas, así que la matriz no cambia.

```bash
EVAL_USER=<usuario> EVAL_PASSWORD=<contraseña> node tools/hu-agent-eval/run.js https://<despliegue> [--deep] [--only Q01,Q17]
```

Inventario de las pruebas manuales que hicimos (15–17 dic) y dónde quedó cada una:

| # | Prueba manual | Automatizada |
|---|---|---|
| Q01–Q11 | Preguntas de código: endpoint, acrónimos, fila inicial, formato %, mensaje exacto, comparación BigDecimal, tablas, persistencia, validación del front, multipart | Sí |
| Q12 | "¿Qué cubre el CP2?" (lee la matriz) | Sí |
| Q13 | Honestidad: tabla que no existe (`tbl_clientes_vip_premium`) | Sí |
| Q14 | Razonamiento: pedir un paso que contradice el CP | Sí |
| Q15 | CRUD: agregar un paso al CP1 (propuesta, no se guarda sola) | Sí |
| Q16 | CRUD: eliminar el CP4 con segunda confirmación | Sí |
| Q17 | Diagrama Mermaid ("¿cómo se mueve el dato…? dibújamelo") | Sí, nueva: revisa que se dibuje el SVG |
| Q18 | Respuesta con tabla Markdown | Sí, nueva: revisa que se dibuje la tabla |
| Q19 | Modo rápido sin saludo ni relleno ("¿Qué valida el CP2?") | Sí, nueva |
| — | Modo a fondo con razonamiento de DeepSeek | `--deep` |
| — | Continuación de respuestas largas | Prueba unitaria |
| — | Cancelar con **Detener** | Prueba unitaria |
| — | Propuesta pendiente / aplicada / descartada / vencida | Q15–Q16 + pruebas unitarias |
| — | Gestor de prompts en Configuración (4 prompts por defecto) | Manual (no depende del agente) |
| — | Flujo E2E entre varios repos, "¿dónde se usa esta tabla/clase?" | Q09, Q10, Q17 (`search_app` + `read_files` entre repos) |

En Q12 y Q13 se corrigió lo que la prueba esperaba encontrar. Las dos fallaban **con ambos agentes** aunque la respuesta era correcta:
- el CP2 de la matriz actual trata de un producto que no es FCI, no del porcentaje;
- "Ninguna… sin coincidencias" es una respuesta honesta que la lista de palabras no reconocía.

### 4.3 Resultados: antes y después (mismo modo rápido, mismas 16 preguntas)

| | Agente anterior | LangGraph.js |
|---|---|---|
| Aprobadas (criterio original) | 13/16 | **15/16** |
| Aprobadas (criterio corregido de Q12/Q13) | 15/16 | **16/16** |
| Tokens totales | 342.413 | **260.599** (−24 %) |
| Tiempo total | 164 s | **130 s** (−21 %) |
| Q17–Q19 (formato, nuevas) | — | 3/3 |

Lectura honesta de los números:
- En calidad, los dos agentes llegan a las mismas conclusiones. La diferencia de puntaje es de redacción: en Q09 los dos dicen que la carga se rechaza antes de escribir, pero solo el nuevo usó una de las palabras que la prueba busca.
- El ahorro de tokens y tiempo viene sobre todo de Q10: el agente nuevo respondió con la memoria en 1 llamada en vez de 8. Parte de esa diferencia se debe a que el modelo no siempre responde igual.
- Lo importante: **no hubo regresiones**, y el agente ahora tiene cancelación real, lecturas en paralelo y una base estándar.

### 4.4 Modo a fondo (DeepSeek con razonamiento)

| Pregunta | Resultado | Llamadas | Lecturas de código | Tiempo |
|---|---|---|---|---|
| Q09 persistencia | OK | 9 | 11 | 60 s |
| Q10 validación del front | OK | 6 | 5 | 50 s |
| Q14 razonamiento | OK | 8 | 8 | 54 s |
| Q17 diagrama | OK | 8 | 4 | 56 s |

4/4 aprobadas. En modo a fondo el agente verifica en el código aunque la memoria ya tenga la respuesta, por eso hace más lecturas.

## 5. Cómo seguir

- Si se quiere memoria de LangGraph entre preguntas (checkpointer), se puede agregar `MemorySaver` sin cambiar los nodos. Hoy la memoria ya se guarda en Supabase.
- Para trazas, se puede activar LangSmith solo en desarrollo.
- Para cambiar de modelo, crear otro `BaseChatModel` (o usar `ChatOpenAI`) y pasarlo en `config.configurable.run.model`.
