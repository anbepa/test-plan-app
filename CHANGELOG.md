# Cambios

Preparación para la migración al proyecto corporativo (Angular 20, carpetas por capas).
Rama `feature/35535_optimizarAngular`. Una entrada por fase, de la más reciente a la más antigua.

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
