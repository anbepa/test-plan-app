# Cambios

Preparación para la migración al proyecto corporativo (Angular 20, carpetas por capas).
Rama `feature/35535_optimizarAngular`. Una entrada por fase, de la más reciente a la más antigua.

## Pantalla congelada al preparar el contexto técnico

### Corregido

- Si el código de la HU cargaba antes de que la IA terminara de interpretar los criterios, la página se quedaba congelada. Ahora espera a que terminen y sigue sola.

## Contexto técnico con LangGraph.js

### Cambiado

- El agente que saca el contexto técnico usa LangGraph.js con la misma base que los dos chats. Conserva sus instrucciones, herramientas y límites.
- El agente conserva completo lo que leyó en pasos anteriores: antes se recortaba. El gasto queda parecido, porque lo repetido se cobra a precio de caché.

## Back separado de Vercel

### Agregado

- Contrato de la API en `docs/api/openapi.yaml` (OpenAPI 3.1) con todas las rutas de `api/`, y `e2e/contrato.js`, que comprueba qué responde cada ruta sin una sesión válida. Sirve igual contra el back de hoy y el futuro.
- `docs/api/respuesta-estandar.md`: la forma de error de cada ruta actual y la forma única del back futuro (`{ data, status, message, count, date }`) para las rutas nuevas. Las rutas actuales no cambian.
- `docs/api/datos-futuros.md`: las operaciones que hoy el navegador hace directo en Supabase y que después pasarán por el back.
- `server/`, `Dockerfile` y `npm run start:api`: las mismas funciones de `api/` corren en local y en Docker como un servicio normal de Node (`GET /health`). `e2e/start-and-test.sh` compila ese servidor y corre el contrato antes de las pruebas E2E.

### Cambiado

- Se quitaron `local-api-server.js` y `github-models-helpers.js`: copiaban a mano las funciones de Vercel y ya no tenían las rutas `devops/*`, el chat de Copilot ni la matriz de riesgos. También `cors`, `he`, `html-to-text` y `sanitize-html`, que solo usaba ese servidor. `jszip` pasa a `dependencies`.
- Validar la sesión solo usa la llave pública de Supabase; la de servicio se pide cuando de verdad se usa.
- `api/` separa rutas, reglas y acceso a datos: las reglas están en `api/_usecases/` y reciben lo que necesitan de afuera (interfaces en `api/_core/ports.ts`); el acceso a Supabase está en `api/_adapters/supabase/`. Las rutas responden igual que antes.
- La lectura de código del back (`api/integrations/code-agent/`) pasa de JavaScript a TypeScript, sin cambiar su lógica.

### Corregido

- `PATCH work-items/{id}/update-fields` sin sesión responde 401 como las demás rutas (antes 500).
- `GET` y `POST /api/serenity-report-azure` validan la sesión primero y responden 401 sin ella. Con sesión se mantiene el respaldo de la configuración por variables de entorno.
- `POST /api/serenity-report-azure` solo firma un `bundlePath` de la carpeta del propio usuario (400 si no). Ya no acepta `bundleUrl`.
- `POST work-items/{id}/upload-evidence` solo descarga reportes `https` del almacenamiento de la app, sin seguir redirecciones (400 si no).

### Eliminado

- Código que ya nadie usaba: más de 100 reexportaciones que quedaron de mover archivos, `_efforts.ts` y `_connections.ts` de GitHub Models, el medidor de tokens que ninguna pantalla encendía y 2 funciones del Agente de QA que solo llamaban las pruebas.
- 27 reglas de estilo, 14 variables CSS y una animación sin uso. Las pantallas se ven igual que antes. La carga inicial baja de 637,6 kB a 634,2 kB.
- `docs/migracion/entrega-angular20.md` y `entrega-buenas-practicas-2.md`: notas de tareas terminadas.
- El enlace firmado del bundle de Serenity ya no se escribe en los registros del servidor; se escribe solo su ruta.

## Modelo y esfuerzo en el chat

### Cambiado

- El modelo de Copilot y su esfuerzo se eligen bajo la caja de texto de los dos agentes, sin salir del chat. Los modelos salen agrupados por lo que gastan. Lo elegido se guarda en tu cuenta y también se usa al generar planes.
- Configuración → GitHub Models queda solo para la conexión: conectar, reconectar, validar, desconectar y activar. Al conectar por primera vez queda activa.
- Mientras el agente responde, o con una tarjeta por aprobar, no se puede cambiar el modelo: toda la pregunta la contesta el mismo.

## Prompts frecuentes del Agente de QA

### Agregado

- El chat del Agente de QA muestra tus prompts frecuentes sobre la caja de texto, como el del agente de la HU. Trae 10 predeterminados y se editan en Configuración → Prompts del Agente de QA (hasta 12 por usuario).
- Un prompt puede tener espacios entre corchetes, por ejemplo `[número de HU]`: el chat los deja seleccionados y no envía la pregunta hasta completarlos. Vale para los dos agentes.

### Cambiado

- Los prompts de los dos agentes comparten la misma barra, el mismo panel y la misma fila por usuario (`hu_agent_prompts`), con una lista para cada uno. No cambia el esquema de la base de datos; las listas guardadas antes siguen siendo las del agente de la HU.
- Los ejemplos fijos del chat vacío se reemplazan por esos prompts.

### Corregido

- «Mis HU del sprint actual» (o del anterior) funciona: Azure solo entiende `@CurrentIteration` con un equipo, así que la API lo cambia por los sprints cuyas fechas incluyen hoy y dice cuál usó.
- Crear un plan desde el Agente de QA llega siempre a la tarjeta de aprobación: los minutos que tarda en generar los escenarios ya no se descuentan del tiempo del agente. Si la HU ya tiene un plan, avisa antes de generar.
- Las preguntas largas gastan menos créditos: los agentes ya no recortan lo leído en cada paso ni cambian sus instrucciones a mitad de la pregunta, así Copilot lo cobra como repetido (hasta 20 veces más barato). Además ven completo lo que leyeron.
- El Agente de QA llama «posible bug» a lo que solo leyó en el código y dice cómo comprobarlo; «confirmado» queda para lo que muestra una ejecución, un log o una evidencia.
- La búsqueda en el módulo Test Plans revisa todos los proyectos de Azure cuando no se indica cuál (antes fallaba).
- Con una tarjeta por aprobar, la caja de escribir ya no se sale del panel del Agente de QA (tampoco en portátiles con poca altura).
- Si Copilot agota el tiempo mientras el Agente de QA elige herramientas, la pregunta se detiene ahí en vez de hacer una segunda llamada.

## GitHub Copilot con el SDK oficial

### Agregado

- El chat de Copilot usa el SDK oficial de GitHub (`@microsoft/copilot-sdk`) dentro de la misma función de Vercel. El navegador no cambia: mismo endpoint y mismo formato.
- Si el SDK no arranca, la petición sigue por la conexión directa. `GITHUB_COPILOT_ENGINE=direct` lo apaga sin tocar código.
- Configuración → Esfuerzo: cuánto razona el modelo de Copilot, como en Visual Studio Code. Ofrece solo los niveles que admite cada modelo, marca el predeterminado y cada modelo recuerda el suyo. Vale para los agentes y para generar escenarios.
- Ingreso con la OAuth App propia, como indica la guía del SDK. Al reconectar, primero se comprueba que Copilot acepta la cuenta y solo entonces se reemplaza la conexión anterior.
- Modelo «Automático» en Configuración: Copilot elige el modelo en cada pregunta, toda la pregunta sigue con ese y la respuesta dice cuál fue. No tiene esfuerzo: GitHub no lo permite. Sin el SDK se usa el más liviano de la cuenta.

### Cambiado

- DeepSeek razona siempre en los chats de los agentes.
- El pie de cada respuesta dice el esfuerzo usado, el modelo que eligió «Automático» o si DeepSeek razonó.

### Eliminado

- Los interruptores «Profundo» (Agente de QA) y «Pensar a fondo» (Agente de HU y sus prompts).

### Corregido

- El Agente de QA ya no consulta la base de datos con un número de Azure en lugar del id del plan: lo busca primero.
- El Agente de QA ya no dice que un pipeline «no tiene ejecuciones» por suponer que era de build o por mirar un solo proyecto: sin proyecto indicado, la API lo busca en todos los de la organización.
- Los niveles altos de razonamiento ya no cortan la respuesta: el tope de escritura crece con el nivel.
- Si Copilot agota el tiempo, los agentes avisan enseguida y dicen qué cambiar; antes repetían la misma llamada hasta 4 veces más.

## Revisión final y limpieza

### Agregado

- El Agente de QA dice el estado de la **última** estabilización sin que haya que darle el número del release.

### Corregido

- La primera pregunta a la IA ya no falla con 502 cuando el modelo no acepta herramientas forzadas: la API la repite sola.
- El Agente de QA avisa cuántos planes hay en total cuando la lista no cabe completa (antes mostraba 25 y callaba el resto).
- Abrir la página de ingreso sin sesión ya no escribe un error en la consola.
- "Sincronizar con plan" ya no propone como nuevos (duplicados) los escenarios que el plan ya tiene, cuando el plan se guardó después de crear la corrida.
- Las corridas muestran el tiempo en español ("hace 5 minutos").
- Con el menú plegado, el círculo del usuario ya no se ve cortado.
- El botón que limpia la búsqueda de planes tiene nombre propio (`plans-btn-clear-search`) y el del menú está en español.

### Eliminado

- Archivos sin uso: `scratch/`, `proxy.conf.json`, `scripts/prompt-validation.js`, `VERCEL_413_SOLUTION.md`, `api/middleware.config.ts`, `src/app/shared/utils/risk-scenarios.ts` y el plan de calidad ya terminado.
- Variables de ejemplo que nadie lee: `ENCRYPTION_KEY`, `AI_PROVIDER`, `NG_APP_*` y `USE_DATABASE`.

## Buenas prácticas que faltaban

### Agregado

- `data-testid` en los 534 controles de `src/app` (botones, campos, listas, áreas de texto y tablas), y en títulos, errores, listas vacías y filas. Nombre: `<pantalla>-<tipo>-<qué es>`, en inglés.
- Pruebas de aceptación en `deployment/` (Playwright, con su propio `package.json`): ingreso, lista de planes, corridas, secciones generales y Configuración. La sesión y los servicios son simulados. Tarea **Aceptación** en GitHub Actions.
- Contratos `ScenarioExportGateway`, `WorkItemGateway`, `RiskMatrixGateway` y `SerenityReportGateway`, registrados en la ruta del Agente de QA.

### Cambiado

- Los servicios del Agente de QA dejan de ser `providedIn: 'root'`: viajan con su ruta y no suben la carga inicial. El dominio ya no tiene excepciones de ESLint.
- `overrides` con versiones seguras de las herramientas de desarrollo: 0 alertas críticas y 0 en las dependencias de la app publicada.
- `index.html` declara `lang="es"`.

### Corregido

- Si la sesión termina sola, el ingreso muestra "Tu sesión terminó. Vuelve a ingresar para continuar.". Si el usuario la cierra, no muestra nada.
- La lista de planes muestra el título con la primera letra en mayúscula ("Consulta De Saldos").

## Fase 5 · Carpetas por capas

### Cambiado

- El código se organiza en `domain/models` (modelos y contratos), `domain/usecases` (plan, ejecución, datos y sincronización de configuración), `infrastructure/driven-adapters` (Supabase, autenticación e integraciones), `infrastructure/helpers/export` y `modules/*` (antes `features/*`). Alias nuevos `@domain/*`, `@infrastructure/*` y `@modules/*`.
- Los contratos de datos pasan de `XxxPort` a `XxxGateway`.
- Cada módulo declara sus rutas (`WELCOME_ROUTES`, `PLAN_GENERATOR_ROUTES`, `PLAN_VIEWER_ROUTES`, `HU_AGENT_ROUTES`, `EXECUTION_ROUTES`, `SETTINGS_ROUTES`) y `app.routes.ts` las une. Mismas direcciones, títulos y guardas.
- ESLint: `domain` no puede importar infraestructura, pantallas, `@ui` ni Supabase (con 4 excepciones escritas), y `no-explicit-any` sigue en `error` en `core`, `shared`, `domain`, `infrastructure` y `ui`.

### Corregido

- `package-lock.json` regenerado con npm 10: `npm ci` vuelve a funcionar en GitHub.
- Se quita `BackdropDirective` sin uso en test-runs (aviso `NG8113`).

## Fase 8 · Idioma `es-CO`

### Cambiado

- La app registra `es-CO` y lo usa como `LOCALE_ID`: los pipes `date` y `number` siguen el formato de Colombia.
- La fecha de las corridas (test-runs) pasa de `12/18/2026` a `18/12/2026`.
- Fecha corta de la lista de conversaciones: `12/18/26, 3:30 PM` → `18/12/26, 3:30 p. m.`.
- `dd MMM yyyy` en ejecución manual: `18 Dec 2026` → `18 dic 2026`.

## Fase 7 · Componentes visuales propios

### Agregado

- `src/app/ui/widgets` con alias `@ui/*`: `app-loader`, `app-empty-state`, `app-status-tag`, `app-paginator` y `app-modal` (OnPush, `input()` / `output()`, una prueba corta cada uno).

### Cambiado

- Ejecuciones (test-runs y manual-execution) usan `app-loader` y `app-empty-state`; test-runs usa `app-paginator` y `app-modal` en sus dos ventanas; Configuración usa `app-status-tag` en los tres paneles de conexión. Mismo aspecto: las reglas pasan al componente y se borran de la pantalla.

## Fase 6 · Entradas y consultas con signals

### Cambiado

- Migración automática: 7 de 11 consultas (`viewChild`) y 6 de 31 entradas (`input()`) pasan a signals. Las demás no se pueden convertir solas y quedan igual.
- Los 10 componentes con `@HostListener` declaran sus eventos en `host: { ... }`, con el mismo evento (`document:`, `window:`) y los mismos argumentos.

### Corregido

- `hu-import.state.ts` declara `huFormDirective` antes de usarlo (la migración lo dejaba sin declarar).
- `viewChild.required` pasa a `viewChild` en seis lugares: la pantalla lee el elemento antes de que exista (error `NG0951`).

## Fase 4 · De CSS a SCSS

### Cambiado

- Los 100 archivos de estilos pasan de `.css` a `.scss` sin reescribir reglas. `styles.scss` carga `tokens` y `shared-components` con `@use`.
- Los componentes nuevos se generan con estilos SCSS.

## Fase 3 · Pruebas, cobertura y calidad

### Agregado

- `karma.conf.js`: en CI (`CI=true`) corre en Chrome sin interfaz y genera cobertura en `text-summary`, `lcov` y `cobertura`, con umbrales mínimos (58 / 47 / 59 / 59) para que no baje.
- Script `test:ci` (`ng test --watch=false --code-coverage`).
- `sonar-project.properties` sin claves ni servidor.
- Este `CHANGELOG.md`.

### Cambiado

- `angular.json`: las pruebas usan `karma.conf.js` y excluyen de la cobertura modelos, contratos, tipos, índices y ambientes.
- `format` incluye archivos `scss`.
- GitHub Actions: "Pruebas unitarias" ejecuta `npm run test:ci`.

## Fase 2 · Constructor nuevo y limpieza

### Cambiado

- Constructor `@angular/build` para compilar, servir, probar y extraer textos.

### Corregido

- Se quitan el renderizado en servidor (`server.ts`, `main.server.ts`, `app.config.server.ts`, `@angular/ssr`, `@angular/platform-server`), `@angular/animations` y `@angular/platform-browser-dynamic`, que no se usaban. El tamaño inicial pasa de 695 kB a 631 kB.

## Fase 1 · Angular 20

### Cambiado

- Angular 20.3, TypeScript 5.9 y angular-eslint 20.
- `tsconfig.app.json` y `tsconfig.spec.json` usan `module: ES2022` y `moduleResolution: bundler`. El `tsconfig.json` raíz no cambia: lo usan las funciones CommonJS de `api/`.
