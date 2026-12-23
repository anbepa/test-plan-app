# Entrega: preparación para Angular 20

Rama `feature/35535_optimizarAngular`, desde `8ed4c1b`. Tamaño inicial de `ng build` (producción) antes de empezar: 683,76 kB.

| Fase | Estado (hecha / parcial / no hecha) | Commit | Revisiones básicas | Tamaño inicial |
|---|---|---|---|---|
| 1. Angular 20 | hecha | `17fe206` | `tsc` app y spec, `check:api`, `npm run build`, `npm ci --dry-run`: pasan | 695,08 kB |
| 2. Constructor nuevo y limpieza | hecha | `932fef4` | `tsc` app y spec, `check:api`, `npm run build`, `npm ci --dry-run`: pasan | 631,46 kB |
| 3. Pruebas, cobertura y calidad | hecha | `68107f9` | `tsc` app y spec, `npm run build`, `error-message.spec.ts` (3 de 3): pasan | 631,46 kB |
| 4. CSS a SCSS | hecha | `83d90d2` | `tsc` app y spec, `npm run build` sin avisos de Sass: pasan | 631,59 kB |
| 5. Carpetas por capas | hecha (sin los 4 contratos de la 5.3, ver abajo) | `b38c921`, `f8ab521`, `9cb89e0` | `tsc` app y spec, `npm run lint` (0 errores, 302 avisos), `npm run build`, `app.routes.spec.ts` (1 de 1): pasan | 633,94 kB |
| 6. Signals | hecha | `d81e41d` | `tsc` app y spec, `npm run build`, 62 de 62 pruebas de test-case-generator y hu-agent | 631,54 kB |
| 7. Componentes visuales propios | hecha | `b0c2714`, `a54e71e`, `dbaceff`, `aa629e2`, `a447763` (`app-modal`); limpieza en `44dabd1` | `tsc` app y spec; pruebas de `src/app/ui` y de las pantallas tocadas (46 de 46) | — |
| 8. Idioma `es-CO` | hecha | `a447763` | `tsc` app y spec, `npm run build`, 68 de 68 pruebas de ejecución | 633,83 kB |
| 9. `OnPush` (opcional) | no hecha | — | — | — |

Versiones instaladas tras la fase 1: Angular 20.3.36, CLI 20.3.43, TypeScript 5.9.3, angular-eslint 20.7.0.

## Commits de la tarea final

| Commit | Qué hace |
|---|---|
| `efea89e` | `package-lock.json` regenerado con npm 10: `npm ci` vuelve a funcionar en GitHub (42 líneas). `package.json` no cambia. |
| `44dabd1` | Quita `BackdropDirective` sin uso en test-runs (`NG8113`) y pone `OnPush` en los componentes de prueba de `empty-state`, `modal` y `status-tag` (305 → 302 avisos de lint). |
| `b38c921` | Fase 5: mueve 317 de 551 archivos con el guion del Anexo A y renombra 10 contratos `XxxPort` → `XxxGateway`. Solo el movimiento. |
| `f8ab521` | Fase 5: reglas de ESLint para `domain`, `infrastructure` y `ui`; mensajes, alias `@domain` / `@infrastructure`, comentarios `.scss` y tabla en `inventario.md`. |
| `9cb89e0` | Fase 5: un archivo de rutas por módulo; `app.routes.ts` las une. Prueba `app.routes.spec.ts`. |
| (este) | Documentación de la entrega y `CHANGELOG.md`. |

## Fase 7: dónde quedó cada componente

| Componente | Usado en | No usado todavía en |
|---|---|---|
| `app-loader` | test-runs y manual-execution (carga de la lista y dos paneles) | plan-viewer, general-sections, test-plan-preview, risk-strategy, plan-execution, hu-agent; el `spinner-sm` en línea de manual-execution |
| `app-empty-state` | test-runs y manual-execution | resto de listas vacías |
| `app-status-tag` | Configuración: paneles de Azure, GitHub (código) y GitHub Models | `status-badge` de ejecuciones, `tcv-badge` de tech-context-view |
| `app-paginator` | test-runs | manual-execution (tiene reglas responsive propias), test-cases-tab, test-plan-viewer |
| `app-modal` | test-runs: Nueva Ejecución y Seleccionar Casos de Prueba | demás ventanas (manual-execution, confirmation-modal, exportación, evidencias) |

## Fase 8: textos que cambian

Ejemplo con el 18 de diciembre de 2026, 3:30 p. m.:

| Dónde | Antes | Después |
|---|---|---|
| Fecha de las corridas (test-runs) | `12/18/2026` | `18/12/2026` |
| Fecha corta de la lista de conversaciones (`date: 'short'`) | `12/18/26, 3:30 PM` | `18/12/26, 3:30 p. m.` |
| Ejecución manual, plan (`dd MMM yyyy`) | `18 Dec 2026` | `18 dic 2026` |
| Porcentaje de avance (`number: '1.0-0'`) | `68` | `68` (sin decimales: no cambia) |
| Fechas `dd/MM/yyyy HH:mm` de Configuración y código | `18/12/2026 15:30` | igual |

No cambian `csv-table.ts` (usa `en-US` a propósito) ni los formatos de Word, PDF, Excel o Azure. Ninguna prueba compara estos textos, así que no fue necesario agregar `LOCALE_ID` en las pruebas.

## Cambios distintos a lo que pedía el plan

- Fase 2: `ng update @angular/cli --name use-application-builder` intentaba descargar la CLI 22, que no acepta Node 24.14. Se ejecutó con `NG_DISABLE_VERSION_CHECK=true` para usar la CLI 20 instalada. El resultado es el mismo: `@angular/build` en compilar, servir, probar y extraer textos.
- Fase 4: en macOS `sed -i` es distinto al de Linux; los reemplazos se hicieron con `perl -pi` y las mismas expresiones.
- Fase 4: `"style": "scss"` quedó en el bloque `schematics` que la fase 1 creó en la raíz de `angular.json`, no dentro del proyecto. Funciona igual.
- Fase 3: el constructor de pruebas ahora es `@angular/build:karma` (esbuild), por la fase 2.
- **Orden:** las fases 6, 7 y 8 se hicieron antes de la 5. El guion mueve igual lo que quedó en `features/`; `src/app/ui` no se mueve.
- Fase 5: no se crearon los 4 contratos de la 5.3. Al medirlo, la carga inicial subía de 634 a 686 kB. `qa-plan-desk`, `qa-scenario-workbench`, `risk-matrix-upload` y `qa-execution-desk` quedan como excepción escrita en `eslint.config.js`.
- Fase 5: el guion se guardó en `$TMPDIR` y no en `/tmp`, porque el sandbox del agente solo permite escribir ahí. Sigue fuera del repositorio.
- Fase 5: la primera ejecución del guion se detuvo en un `git mv` porque otro proceso de git (el editor) tenía `.git/index.lock`. Se hizo `git reset --hard && git clean -fd src` (el árbol estaba limpio) y la segunda ejecución terminó bien.
- Limpieza: en `modal.component.spec.ts` el contador no se convirtió en signal; la prueba lo lee desde el componente y no desde la pantalla, así que sigue funcionando con `OnPush`.
- Fase 6: `@HostListener` estaba en 10 archivos, no en 11 (en `flow-steps.state.ts` solo aparece en un comentario).
- Fase 7: `app-empty-state` y `app-modal` reciben el título en `heading`, no en `title`, para no poner un tooltip en el elemento. La salida de `app-modal` se llama `closed`, no `close`, para no chocar con el evento nativo.

## Lo que no se pudo hacer y por qué

- **Subir los commits de esta tarea.** GitHub rechazó el push con 403: la cuenta del agente no tiene permiso de escritura en el repositorio. Los commits desde `efea89e` están solo en el equipo local; el push lo hace el usuario. Los commits anteriores, hasta `a447763`, sí están en la rama remota.
- **Contratos de la 5.3.** No se crearon a propósito (ver arriba).
- **Fase 9.** Es opcional y no entra en esta tarea.

## Pendiente de revisar después

- La suite completa de pruebas (`npm run test:ci`), en especial con el constructor `@angular/build:karma` y los umbrales de cobertura.
- Que Vercel compile con Angular 20 y el constructor nuevo (la salida sigue en `dist/test-plan-app/browser`).
- Ingreso, abrir un plan, ejecutar un plan, ventana de evidencias, descargas de Word, PDF y Excel, configuración, Agente de HU y Agente de QA.
- Que las pantallas con componentes nuevos se vean igual: test-runs, manual-execution y Configuración.
- Que la tarea "Pruebas unitarias" de GitHub Actions pase con `npm run test:ci`, y que las 3 tareas de GitHub vuelvan a verde con el lock nuevo.
- La suite completa después del movimiento por capas (solo se corrió `app.routes.spec.ts`).

## Mejoras encontradas que no se hicieron

- En este equipo `ng test` necesita `NODE_OPTIONS=--max-old-space-size=8192`; sin eso, se queda sin memoria al compilar las pruebas.
- La indentación del contenido de las dos ventanas de test-runs quedó con dos espacios de más; `npm run format` la corrige.
