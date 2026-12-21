# Plan de calidad: estado final

**Plan completo:** `docs/plan-calidad-codigo.md`. **Revisado el 2026-12-21.** Las fases A, B, C y D están terminadas. Solo queda la fase E, que es opcional.

## Verificación

| Revisión | Antes | Ahora |
|---|---|---|
| `tsc` (app y pruebas) | 0 errores | 0 errores |
| `ng test` | 487 pasan | 706 pasan, 0 fallas |
| `ng build` (inicial) | 686 kB | 686 kB |
| Lint | 0 errores, 565 avisos | 0 errores, 505 avisos |
| `no-explicit-any` | 213 | 121, y es `error` en `core` y `shared` |
| E2E (`e2e/run.js`) | 18/18, sin abrir ningún plan | 18/18, abriendo un plan real |

Cobertura de líneas: 59,7 % en total; ejecución 70 %, generador 85 %, visor de planes 92 %, configuración 90 %.

## Fase D: archivos divididos

| Archivo | Antes (ts / html / css) | Ahora |
|---|---|---|
| `plan-execution.component` | 2.556 / 1.704 / 2.699 | menos de 550 cada uno |
| `test-case-generator.component` | 2.400 / 1.332 / 1.919 | menos de 300 cada uno |
| `test-plan-viewer.component.ts` | 1.835 | 363 |
| `configuracion.component` | 1.276 / 1.047 / 1.182 | menos de 140 cada uno |

- Cada pantalla guarda su lógica en `state/*.state.ts` y sus partes visuales en componentes hijos que reciben la pantalla como `vm`.
- Los specs de la fase A.1 pasaron sin cambios. El aspecto se comparó antes y después en tres anchos (1400, 900 y 420).
- `app-image-editor` y `app-data-editor` siguen en la plantilla de `plan-execution` porque el spec los reemplaza ahí.

## Error corregido

Recargar la página después de crear una ejecución abría otra vacía y dejaba la anterior sin enlazar. Ahora se abre la misma.

## Comportamientos por revisar (no se cambiaron)

- Una ejecución nunca queda en estado "Fallido" por sí sola: exige que todos los casos estén completados.
- `test-runs` y `manual-execution` no avisan si falla la base de datos.
- El visor de planes muestra un error cuando la lista está vacía.
- En el generador, si se corta la respuesta de la IA el error se guarda, pero no se ve en el formulario.
- "Descartar y volver" en el generador puede dejar el formulario a medias durante un instante (ya pasaba antes).
- Cambiar estados desde la lista de escenarios no actualiza el avance de la corrida.
- El Agente de QA dice "El agente no pudo responder" cuando la cuenta de IA no tiene saldo, sin explicar el motivo.

## Fase E (opcional)

- **OnPush:** 51 componentes por revisar, uno por commit.
- **Accesibilidad:** 106 avisos (44 de teclado, 39 de foco, 22 de etiquetas y 1 de `autofocus`).
