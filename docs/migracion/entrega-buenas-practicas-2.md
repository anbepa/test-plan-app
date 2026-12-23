# Entrega: buenas prácticas que faltaban

Rama `feature/35535_optimizarAngular`, desde `ee4518e`. Los parches de los anexos A a D se aplicaron con `git apply` sin cambios a mano.

| Parte | Commit | Revisiones |
|---|---|---|
| 1. Versiones seguras | `c4921d3` build: fija versiones seguras de las herramientas de desarrollo | `npm@10 ci`: pasa. `npm audit`: 23 alertas (5 altas, 17 moderadas, 1 baja, 0 críticas). `npm audit --omit=dev`: 0. `check:api`: pasa. Pruebas de `shared/utils`: 23 de 23. `karma` sigue con `glob` 7.2.3. |
| 2. Contratos por ruta | `903e13d` refactor: registra los contratos del Agente de QA en su ruta | Pruebas de `domain/usecases` y `modules/qa-agent`: 80 de 80. Lint sin excepciones para el dominio. Carga inicial: 635,36 kB. |
| 3. Sesión, título e idioma | `0045e15` fix: avisa cuando termina la sesión y corrige el título de los planes | Pruebas de `core/auth`, `app.component` y `plan-viewer`: 36 de 36. |
| 4. Aceptación | `b2604fd` test: agrega pruebas de aceptación con servicios simulados | `build:vercel` con valores simulados; `deployment`: 5 de 5. |
| 5.1 `data-testid` | `49f8d84` test: agrega data-testid en plan-viewer | Verificador: 72 controles, 0 sin `data-testid`, 0 plantillas con otros cambios. |
| 5.2 | `46eed3d` test: agrega data-testid en execution | Verificador: 136, 0, 0. Pruebas de `execution` y `plan-viewer`: 98 de 98. |
| 5.3 | `8a88983` test: agrega data-testid en shared/components | Verificador: 113, 0, 0. Pruebas de `shared/components`: 13 de 13. |
| 5.4 | `bcbf93e` test: agrega data-testid en plan-generator | Verificador: 80, 0, 0. Pruebas de `plan-generator`: 51 de 51. |
| 5.5 | `895939c` test: agrega data-testid en hu-agent y qa-agent | Verificador: 46 y 18, 0, 0. Pruebas de `hu-agent` y `qa-agent`: 52 de 52. |
| 5.6 | `60a0873` test: agrega data-testid en settings, core, ui y welcome | Verificador sobre `src/app`: **534 controles, 0 sin `data-testid`, 0 plantillas con otros cambios**. Pruebas de `settings`, `core`, `ui`, `welcome` y `app.component`: 356 de 356. Carga inicial: 636,34 kB. |
| 6. Más aceptación | `aa3e777` test: aceptación de corridas, secciones y configuración | `deployment`: 12 de 12. Con `--repeat-each=3`: 36 de 36. |

En todas las partes: `tsc` de app y de pruebas pasan, `npm run lint` da 0 errores (302 avisos) y `npm run build` compila.

## `data-testid` por pantalla

644 atributos: los 534 controles (`button`, `input`, `select`, `textarea`, `table`) más 110 títulos, errores, listas vacías y filas.

| Prefijo | Pantalla o componente | Cantidad |
|---|---|---|
| `plans` | Lista y detalle de planes (`/viewer`) | 38 |
| `sections` | Secciones generales | 12 |
| `risk` | Estrategia de riesgos | 32 |
| `preview` | Previsualizar plan | 6 |
| `runs` | Corridas (`/viewer/test-runs`) | 39 |
| `manual` | Ejecución manual | 38 |
| `exec` | Ejecutar plan: pantalla, casos, menú, evidencias por paso, sincronizar, detalle | 66 |
| `serenity` | Historial de reportes Serenity | 9 |
| `evidence` | Gestionar evidencias | 30 |
| `upload` | Subir evidencias a Azure | 32 |
| `download` | Descargar evidencias | 16 |
| `export` | Gestionar y exportar plan, Word y PDF | 17 |
| `image` | Editor de imagen | 15 |
| `data` | Editor de datos | 6 |
| `confirm` | Ventana de confirmación | 6 |
| `chat` | Chat de los agentes | 6 |
| `context` | Resumen técnico del agente | 2 |
| `generator` | Generador: pasos, cobertura y vista previa | 62 |
| `case` | Editor de casos del generador | 16 |
| `refiner` | Editar / refinar casos | 22 |
| `scenarios` | Escenarios de la HU | 40 |
| `hu-agent` | Agente de la HU | 14 |
| `qa-agent` | Agente de QA: página, conversaciones y aprobaciones | 23 |
| `settings` | Configuración y sus 7 paneles | 74 |
| `auth` | Ingreso | 7 |
| `toast` | Avisos | 4 |
| `modal`, `paginator` | Componentes de `ui` | 2 y 3 |
| `menu` | Menú lateral (`app.component.ts`) | 4 |
| `welcome` | Bienvenida | 3 |

## Lo que cambió frente al plan

- **`tarea-pruebas-evidencias.md`.** No está en el repositorio ni hay commits que la mencionen. Se asumió que no había nada pendiente.
- **Commits y push.** El sistema de permisos del agente rechazó el commit y el push de la parte 1. El usuario pidió seguir y dejarlos para el final. Al cerrar cada parte se guardó una copia de los archivos cambiados, y con esas copias se armó un commit por parte, en orden. Por eso la rama se subió una sola vez, al final.
- **Verificador del anexo E.** Como no había commit antes de la parte 5, se usó una copia del verificador que toma como base el estado al cerrar la parte 4, sacado de esa copia. Las reglas de comparación y de conteo son las mismas.
- **Archivos temporales.** Quedaron en `$TMPDIR` y no en `/tmp`: en macOS es la carpeta temporal del usuario.
- **Nombres:**
  - `textarea` usa el tipo `input`, como cualquier campo, y los `radio` usan el tipo `radio`, que no está en la tabla.
  - Las pantallas sin título propio (secciones, riesgos, previsualizar, refinar, generador) usan como título el último elemento de la ruta de navegación: `sections-title`, `risk-title`, etc.
  - `tech-context-view` no tenía prefijo en el plan; usa `context`.
  - También llevan nombre las filas de las tablas principales (`plans-row`, `runs-row`, `manual-row`, `refiner-row`, `scenarios-row`) y las tarjetas de secciones (`sections-card`).
- **Nombres repetidos a propósito:**
  - `evidence-download-modal` y `evidence-upload-modal` tienen el mismo contenido dos veces: en ventana y embebido. Nunca se muestran juntos, así que cada control lleva el mismo nombre en las dos versiones.
  - En Configuración, el botón de abrir y cerrar es el mismo componente en las 7 secciones: `settings-btn-section-toggle`. Se distingue por la sección que lo contiene: `settings-section-azure`, `-github-code`, `-github-models`, `-general`, `-cells`, `-risk` y `-prompts`.
- **Parte 6:**
  - `plans.page.ts` ahora también expone `retry`, que antes la prueba buscaba por texto, y la prueba compara el título con `PLANS_TITLE`.
  - En secciones generales, el plan se lee con GET y se guarda con PATCH sobre `test_plans`. La simulación responde 204 al PATCH.
  - En Configuración, "no guarda" se comprueba anotando las escrituras a `/rest/v1/` desde el clic. Con una prueba temporal se comprobó que una plantilla válida sí escribe (`POST user_general_sections`); esa prueba se borró.
- **`build:vercel`** reescribe `src/environments/environment.prod.ts`. Se guardó una copia antes de las partes 4 y 6 y se devolvió el archivo original al terminar (mismo `shasum`). Git lo ignora.

## Lo que no se pudo hacer y por qué

- **Revisión de textos sensibles.** Antes de escribir esta entrega, el sistema de permisos rechazó un comando de solo lectura que contaba los `data-testid` y buscaba textos sensibles en `deployment/`. No se repitió. Los conteos salen de lo que informó la herramienta al aplicar cada módulo. Los archivos nuevos de `deployment/` usan solo datos inventados (`ejemplo.test`, `simulado`).
- **La suite completa y `e2e/run.js`** no se corrieron, como pide el plan. Se revisan después.

## Pendiente de revisar después

- Que las 4 tareas de **Pruebas** en GitHub Actions pasen con la rama subida, en especial la nueva **Aceptación**.
- La suite completa (`npm run test:ci`) con los cambios de las partes 2, 3 y 5.
