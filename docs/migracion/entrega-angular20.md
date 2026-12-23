# Entrega: preparación para Angular 20

Rama `feature/35535_optimizarAngular`, desde `8ed4c1b`. Tamaño inicial de `ng build` (producción) antes de empezar: 683,76 kB.

| Fase | Estado (hecha / parcial / no hecha) | Commit | Revisiones básicas | Tamaño inicial |
|---|---|---|---|---|
| 1. Angular 20 | hecha | `17fe206` | `tsc` app y spec, `check:api`, `npm run build`, `npm ci --dry-run`: pasan | 695,08 kB |
| 2. Constructor nuevo y limpieza | hecha | `932fef4` | `tsc` app y spec, `check:api`, `npm run build`, `npm ci --dry-run`: pasan | 631,46 kB |
| 3. Pruebas, cobertura y calidad | hecha | `68107f9` | `tsc` app y spec, `npm run build`, `error-message.spec.ts` (3 de 3): pasan | 631,46 kB |
| 4. CSS a SCSS | hecha | `83d90d2` | `tsc` app y spec, `npm run build` sin avisos de Sass: pasan | 631,59 kB |
| 5. Carpetas por capas | no hecha | — | — | — |
| 6. Signals | hecha | `d81e41d` | `tsc` app y spec, `npm run build`, 62 de 62 pruebas de test-case-generator y hu-agent | 631,54 kB |
| 7. Componentes visuales propios | hecha | `b0c2714`, `a54e71e`, `dbaceff`, `aa629e2`; `app-modal` sin confirmar | `tsc` app y spec; pruebas de `src/app/ui` y de las pantallas tocadas (46 de 46) | — |
| 8. Idioma `es-CO` | hecha, sin confirmar | — | `tsc` app y spec, `npm run build`, 68 de 68 pruebas de ejecución | 633,83 kB |
| 9. `OnPush` (opcional) | no hecha | — | — | — |

Versiones instaladas tras la fase 1: Angular 20.3.36, CLI 20.3.43, TypeScript 5.9.3, angular-eslint 20.7.0.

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
- **Orden:** las fases 6, 7 y 8 se hicieron antes de la 5, porque el guion de la 5.1 no se pudo ejecutar. El guion mueve igual lo que quedó en `features/`; `src/app/ui` no se mueve.
- Fase 6: `@HostListener` estaba en 10 archivos, no en 11 (en `flow-steps.state.ts` solo aparece en un comentario).
- Fase 7: `app-empty-state` y `app-modal` reciben el título en `heading`, no en `title`, para no poner un tooltip en el elemento. La salida de `app-modal` se llama `closed`, no `close`, para no chocar con el evento nativo.

## Lo que no se pudo hacer y por qué

- **Subir los commits.** El sistema de permisos del agente rechazó el push. Todo está solo en el equipo local; el push lo hace el usuario.
- **Confirmar `app-modal`, la fase 8 y este documento.** El commit fue rechazado; los cambios están en el árbol de trabajo, compilan y sus pruebas pasan.
- **Fase 5.** El sistema de permisos rechazó ejecutar el guion del Anexo A (`node mover-capas.js`). Para hacerla: confirmar los cambios pendientes, dejar el árbol limpio y ejecutar el guion en un commit aparte; después, 5.1 (ESLint e inventario), 5.2 (rutas por módulo) y 5.3 (contratos del dominio).
- **Fase 9.** Es opcional y el plan la deja para cuando las fases 1 a 8 estén completas y subidas.

## Pendiente de revisar después

- La suite completa de pruebas (`npm run test:ci`), en especial con el constructor `@angular/build:karma` y los umbrales de cobertura.
- `npm run lint` (el plan lo pide en la fase 5, que no se hizo).
- Que Vercel compile con Angular 20 y el constructor nuevo (la salida sigue en `dist/test-plan-app/browser`).
- Ingreso, abrir un plan, ejecutar un plan, ventana de evidencias, descargas de Word, PDF y Excel, configuración, Agente de HU y Agente de QA.
- Que las pantallas con componentes nuevos se vean igual: test-runs, manual-execution y Configuración.
- Que la tarea "Pruebas unitarias" de GitHub Actions pase con `npm run test:ci`.

## Mejoras encontradas que no se hicieron

- En este equipo `ng test` necesita `NODE_OPTIONS=--max-old-space-size=8192`; sin eso, se queda sin memoria al compilar las pruebas.
- Quedan comentarios que nombran archivos `.css` (por ejemplo, "Los estilos compartidos están en src/styles/shared-components.css"). No se cambiaron porque son solo texto.
- La indentación del contenido de las dos ventanas de test-runs quedó con dos espacios de más; `npm run format` la corrige.
