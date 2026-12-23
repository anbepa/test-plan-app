# Entrega: preparación para Angular 20

Rama `feature/35535_optimizarAngular`, desde `8ed4c1b`. Tamaño inicial de `ng build` (producción) antes de empezar: 683,76 kB.

| Fase | Estado (hecha / parcial / no hecha) | Commit | Revisiones básicas | Tamaño inicial |
|---|---|---|---|---|
| 1. Angular 20 | hecha | `17fe206` | `tsc` app y spec, `check:api`, `npm run build`, `npm ci --dry-run`: pasan | 695,08 kB |
| 2. Constructor nuevo y limpieza | hecha | `932fef4` | `tsc` app y spec, `check:api`, `npm run build`, `npm ci --dry-run`: pasan | 631,46 kB |
| 3. Pruebas, cobertura y calidad | hecha | `68107f9` | `tsc` app y spec, `npm run build`, `error-message.spec.ts` (3 de 3): pasan | 631,46 kB |
| 4. CSS a SCSS | hecha | `83d90d2` | `tsc` app y spec, `npm run build` sin avisos de Sass: pasan | 631,59 kB |
| 5. Carpetas por capas | no hecha | — | — | — |
| 6. Signals | no hecha | — | — | — |
| 7. Componentes visuales propios | no hecha | — | — | — |
| 8. Idioma `es-CO` | no hecha | — | — | — |
| 9. `OnPush` (opcional) | no hecha | — | — | — |

Versiones instaladas tras la fase 1: Angular 20.3.36, CLI 20.3.43, TypeScript 5.9.3, angular-eslint 20.7.0.

## Cambios distintos a lo que pedía el plan

- Fase 2: `ng update @angular/cli --name use-application-builder` intentaba descargar la CLI 22, que no acepta Node 24.14. Se ejecutó con `NG_DISABLE_VERSION_CHECK=true` para usar la CLI 20 instalada. El resultado es el mismo: `@angular/build` en compilar, servir, probar y extraer textos.
- Fase 4: en macOS `sed -i` es distinto al de Linux; los reemplazos se hicieron con `perl -pi` y las mismas expresiones.
- Fase 4: `"style": "scss"` quedó en el bloque `schematics` que la fase 1 creó en la raíz de `angular.json`, no dentro del proyecto. Funciona igual.
- Fase 3: el constructor de pruebas ahora es `@angular/build:karma` (esbuild), por la fase 2.

## Lo que no se pudo hacer y por qué

- **Subir los commits.** El sistema de permisos del agente rechazó `git push origin HEAD:feature/35535_optimizarAngular`. Las fases 1 a 4 están solo en el equipo local.
- **Fases 5 a 9.** El sistema de permisos rechazó ejecutar el guion del Anexo A (`node mover-capas.js`), que no alcanzó a mover nada. Las fases siguientes usan las rutas nuevas y el plan exige hacerlas en orden, por eso no se adelantaron.

## Pendiente de revisar después

- La suite completa de pruebas (`npm run test:ci`), en especial con el constructor `@angular/build:karma` y los umbrales de cobertura.
- Que Vercel compile con Angular 20 y el constructor nuevo (la salida sigue en `dist/test-plan-app/browser`).
- Ingreso, abrir un plan, ejecutar un plan, ventana de evidencias, descargas de Word, PDF y Excel, configuración, Agente de HU y Agente de QA.
- Que la tarea "Pruebas unitarias" de GitHub Actions pase con `npm run test:ci`.

## Mejoras encontradas que no se hicieron

- En este equipo `ng test` necesita `NODE_OPTIONS=--max-old-space-size=8192`; sin eso, se queda sin memoria al compilar las pruebas.
- Quedan comentarios que nombran archivos `.css` (por ejemplo, "Los estilos compartidos están en src/styles/shared-components.css"). No se cambiaron porque son solo texto.
