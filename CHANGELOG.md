# Cambios

Preparación para la migración al proyecto corporativo (Angular 20, carpetas por capas).
Rama `feature/35535_optimizarAngular`. Una entrada por fase, de la más reciente a la más antigua.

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
