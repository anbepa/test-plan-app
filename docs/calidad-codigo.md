# Calidad del código: estado final

**Revisado el 2026-12-22.** Las fases A, B, C, D y E están terminadas.

## Verificación

| Revisión | Antes | Ahora |
|---|---|---|
| `tsc` (app y pruebas) | 0 errores | 0 errores |
| `ng test` | 487 pasan | 711 pasan, 0 fallas |
| `ng build` (inicial) | 686 kB | 688 kB |
| Lint | 0 errores, 565 avisos | 0 errores, 377 avisos |
| `no-explicit-any` | 213 | 105, y es `error` en `core` y `shared` |
| E2E (`e2e/run.js`) | 18/18, sin abrir ningún plan | 15/18, abriendo un plan real; las 3 fallas son por la cuenta de IA sin saldo |

Cobertura de líneas: 59,7 % en total; ejecución 70 %, generador 85 %, visor de planes 92 %, configuración 90 %.

## Fase D: archivos divididos

| Archivo | Antes (ts / html / css) | Ahora |
|---|---|---|
| `plan-execution.component` | 2.556 / 1.704 / 2.699 | 102 el ts; menos de 550 cada parte |
| `test-case-generator.component` | 2.400 / 1.332 / 1.919 | 181 el ts; menos de 300 cada parte |
| `test-plan-viewer.component.ts` | 1.835 | 108 |
| `configuracion.component` | 1.276 / 1.047 / 1.182 | menos de 140 cada uno |
| `manual-execution.component.ts` | 947 | 165 |
| `hu-scenarios-view.component.ts` | 864 | 129 |
| `test-plan-generator.component.ts` | 976 | 88 (gran parte no la usaba ninguna pantalla) |

- Cada pantalla guarda su lógica en `state/*.store.ts`: clases `@Injectable()` que la pantalla lista en `providers`. La pantalla y sus componentes hijos las piden con `inject()`; ya no se hereda entre clases ni se pasa la pantalla como `vm`.
- Los datos que ve la plantilla son `signal` o `computed`. Lo que se edita se cambia creando una copia, no por dentro.
- Los estilos de `manual-execution`, `test-plan-viewer`, `hu-scenarios-view`, `test-case-editor`, `test-runs` y `app` están en `styles/*.css`. El orden de `styleUrls` importa: es el del archivo original. Cada archivo debe incluir los `@keyframes` que usa, salvo los globales.
- Los specs de la fase A.1 pasaron sin cambios. El aspecto se comparó antes y después en tres anchos (1400, 900 y 420).
- `app-image-editor` y `app-data-editor` siguen en la plantilla de `plan-execution` porque el spec los reemplaza ahí.

## Error corregido

Recargar la página después de crear una ejecución abría otra vacía y dejaba la anterior sin enlazar. Ahora se abre la misma.

## Comportamientos corregidos

- Una ejecución queda "Fallida" en cuanto falla un escenario, aunque queden otros pendientes.
- `test-runs` y `manual-execution` avisan si falla la base de datos y ofrecen "Reintentar".
- El visor de planes ya no muestra un error cuando la lista está vacía.
- El generador muestra en el formulario el motivo del error de la IA.
- Cambiar estados desde la lista de escenarios actualiza el avance de la corrida.
- Si la cuenta de IA no tiene saldo, el mensaje lo dice.
- El menú de exportar de los escenarios se cierra con un clic afuera o con Escape.

- Reiniciar el formulario del generador ya no deja campos en `null` ni borra la célula y la fuente de contexto.
- Una corrida marcada "Bloqueada" conserva ese estado mientras su ejecución no tenga resultados.
- La prueba E2E borra su conversación aunque la IA falle.

## Fase E

- **Accesibilidad:** de 106 avisos a 0. Los modales y menús usan `appBackdrop`, `appClickBoundary` y `appFocusOnOpen` (`shared/directives`).
- **OnPush:** en todos los componentes. Como el estado son signals, la pantalla se actualiza sola y no se usa `ChangeDetectorRef`. ESLint marca error si un componente no lo tiene, si aparece `any` o si una clase de `modules/` hereda de otra.
