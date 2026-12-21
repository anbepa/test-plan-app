# Lo que falta del plan de calidad (para el agente que lo termina)

**Rama:** `feature/35535_optimizarAngular`. **Plan completo:** `docs/plan-calidad-codigo.md`. Las reglas de la sección 0 siguen vigentes: no cambiar el comportamiento visible, no tocar Vercel ni la BD, no subir secretos, no desactivar pruebas y no hacer merge a `main`.

**Estado revisado el 2026-12-21, sobre el commit `66d1f18`.**

| Revisión | Resultado |
|---|---|
| `tsc` (app y pruebas) | 0 errores |
| `ng test` | 487/487 pasan, 0 fallas (A.0 resuelto) |
| `ng build` | OK, 686 kB iniciales |
| E2E (`e2e/run.js`, lo corre Claude) | 18/18 OK |
| Lint | 0 errores, 565 *warnings* (línea base: 667) |
| `no-explicit-any` | **213** (línea base 320, meta < 150) |

**Ya terminado:**
- A.0: arreglada la prueba de `TestCaseRefiner`.
- *Fixtures* y puertos falsos en `src/testing/`.
- Fase C: proxies de IA con sesión.
- `takeUntilDestroyed` en `general-sections-view`.
- `core/ai`, `core/data`, `core/http` y `core/config`: 0 `any`.

---

## Antes de cada commit

Hay varios agentes trabajando en la misma rama.

1. Trae lo último y mézclalo:
   ```bash
   git fetch origin feature/35535_optimizarAngular
   git merge --no-edit FETCH_HEAD
   ```
2. Corre las 5 verificaciones. Todas deben pasar:
   ```bash
   npx tsc -p tsconfig.app.json --noEmit
   npx tsc -p tsconfig.spec.json --noEmit
   npm run lint
   npx ng test --watch=false --browsers=ChromeHeadless
   npx ng build
   ```
3. Haz commits pequeños: **una pantalla o un archivo por commit**. Si te toca escribir la prueba de una pantalla, súbela aunque otras sigan a medias. Lo que queda en local no cuenta.

---

## 1. Fase A.1: pruebas de las 8 pantallas grandes (va primero)

**Estado: 0 de 8 en la rama.** La de `test-plan-viewer` existe solo en local y falta subirla.

| # | Archivo de prueba que debe existir | Mínimo de pruebas | Cobertura de líneas mínima |
|---|---|---|---|
| 1 | `src/app/features/execution/plan-execution/plan-execution.component.spec.ts` | 15 | 40 % |
| 2 | `src/app/features/plan-generator/test-case-generator/test-case-generator.component.spec.ts` | 15 | 40 % |
| 3 | `src/app/features/plan-viewer/test-plan-viewer.component.spec.ts` | 12 | 40 % |
| 4 | `src/app/features/settings/configuracion/configuracion.component.spec.ts` | 10 | 40 % |
| 5 | `src/app/features/plan-generator/test-plan-generator/test-plan-generator.component.spec.ts` | 8 | — |
| 6 | `src/app/features/execution/manual-execution/manual-execution.component.spec.ts` | 8 | — |
| 7 | `src/app/features/hu-agent/hu-scenarios-view/hu-scenarios-view.component.spec.ts` | 6 | — |
| 8 | `src/app/features/execution/test-runs/test-runs.component.spec.ts` | 6 | — |

**Cómo:** sigue la sección A.2 del plan.
- Reutiliza `src/testing/fake-ports.ts` y `src/testing/fixtures/*`.
- Simula los puertos y los servicios de IA, no Supabase.
- Busca elementos por texto o rol. No uses *snapshots* ni agregues `data-testid`.
- Cubre por pantalla:
  - que se crea y muestra los datos;
  - el estado vacío y el de error;
  - que cada acción principal llama al puerto o servicio correcto con los argumentos correctos;
  - la navegación;
  - los cálculos visibles (porcentajes, contadores, filtros).
- Si una prueba descubre un error, **no lo arregles**: márcala con `// COMPORTAMIENTO ACTUAL: …` y anótalo.

**Hecho cuando:**
- [ ] Existen los 8 specs con su mínimo de pruebas.
- [ ] `npx ng test --watch=false --code-coverage` da ≥ 40 % de líneas en los 4 primeros. Anota los porcentajes.
- [ ] `git diff --stat` de la fase solo muestra `*.spec.ts` y `src/testing/**`: **ningún archivo de producción cambia en A.1**.
- [ ] 0 fallas en la suite.

---

## 2. Fase B: quitar `any` y subir la regla a `error`

**Meta:** quitar al menos **64** `any` para bajar de 213 a menos de 150, y dejar `core` y `shared` en 0.

### B.1 `core` y `shared`: 106 `any` hoy (87 sin `image-editor`)

| `any` | Archivo |
|---|---|
| 16 | `src/app/core/export/export-engine.ts` |
| 8 | `src/app/core/export/serenity-export.service.ts` |
| 8 | `src/app/core/integrations/azure-devops-evidence.service.ts` |
| 6 | `src/app/core/database/execution-storage.service.ts` |
| 5 | `src/app/core/database/database-helper.service.ts` |
| 5 | `src/app/core/export/evidence-upload-orchestrator.service.ts` |
| 5 | `src/app/core/export/serenity-report.service.ts` |
| 5 | `src/app/shared/components/data-editor/data-editor.component.ts` |
| 4 | `src/app/core/database/test-plan-mapper.service.ts` |
| 4 | `src/app/shared/components/confirmation-modal/confirmation-modal.component.ts` |
| 3 | `src/app/core/services/execution-plan-sync.service.ts` |
| 3 | `src/app/shared/utils/mermaid-diagrams.ts` |
| 2 | `src/app/core/auth/auth.service.ts` |
| 2 | `src/app/shared/components/evidence-manager/evidence-manager.component.ts` |
| 2 | `src/app/shared/components/plan-export-modal/plan-export-modal.component.ts` |
| 2 | `src/app/shared/models/azure-devops-evidence.model.ts` |
| 1 c/u | `core/export/evidence-compression.service.ts`, `core/services/transient-retry.ts`, `shared/components/evidence-download-modal`, `evidence-upload-modal`, `excel-matrix-exporter`, `word-exporter`, `shared/models/database.model.ts`, `shared/models/hu-data.model.ts` |
| 19 | `src/app/shared/components/image-editor/image-editor.component.ts`: **fuera de alcance** (eventos del canvas) |

### B.2 Pantallas con más `any` (para llegar a < 150)

| `any` | Archivo |
|---|---|
| 26 | `src/app/features/plan-viewer/test-plan-viewer.component.ts` |
| 17 | `src/app/features/execution/manual-execution/manual-execution.component.ts` |
| 13 | `src/app/features/execution/plan-execution/plan-execution.component.ts` |
| 13 | `src/app/features/hu-agent/hu-scenarios-view/hu-scenarios-view.component.ts` |

> **Orden recomendado:** primero B.1. Toca los archivos de B.2 **solo cuando su spec de A.1 ya esté en la rama**. Así, si el cambio de tipos altera algo, la prueba lo detecta.

**Cómo:** sigue la sección B.2 del plan.
- Usa los modelos de `shared/models/` y los tipos de `core/data/ports/`.
- Para respuestas externas (Azure, IA), usa `unknown` con una función de guarda.
- **No cambies la lógica.** Si es inevitable, usa `// eslint-disable-next-line @typescript-eslint/no-explicit-any -- motivo` y anótalo.

### B.3 Subir la regla a `error` en `eslint.config.js`

Hazlo **en el mismo commit** en que `core` y `shared` queden en 0, para que el lint nunca quede en rojo. Agrega este bloque **antes** del bloque de `src/**/*.spec.ts`, para que las pruebas sigan permitiendo `any`:

```js
{
  files: ['src/app/core/**/*.ts', 'src/app/shared/**/*.ts'],
  ignores: ['src/**/*.spec.ts', 'src/app/shared/components/image-editor/**'],
  rules: { '@typescript-eslint/no-explicit-any': 'error' },
},
```

**Hecho cuando:**
- [ ] `core/**` y `shared/**` (salvo `image-editor`) tienen 0 `any`, o solo `eslint-disable` justificados y listados.
- [ ] El bloque de arriba está en `eslint.config.js` y `npm run lint` da 0 errores.
- [ ] El total de `no-explicit-any` es **menor de 150**. Para contarlo: `npx eslint src -f json | node -e "…"`, o cuenta las líneas de `npm run lint` con esa regla.
- [ ] Los specs de A.1 pasan **sin cambios**.

---

## 3. Fase D: partir los componentes grandes (solo cuando A.1 esté completa)

**No empezar** hasta que estén en la rama los specs de A.1 del componente que vas a partir. Sigue la sección D del plan.

| Archivo | Líneas hoy | Meta |
|---|---|---|
| `plan-execution.component` (ts / html / css) | 2.556 / 1.704 / 2.699 | < 800 cada uno |
| `test-case-generator.component` (ts / html / css) | 2.400 / 1.332 / 1.919 | < 800 cada uno |
| `test-plan-viewer.component.ts` | 1.835 | < 800 |
| `configuracion.component` (ts / html) | 1.276 / 1.047 | < 700 |
| `core/ai/code-agent-runner.ts` | 2.052 | < 900 |
| `core/export/export-engine.ts` | 1.560 | < 800 |
| `core/database/execution-storage.service.ts` | 1.083 | < 700 |

**Cómo, en este orden:**
1. Funciones puras a un `*.utils.ts`, cada una con su prueba.
2. Componentes hijos de presentación con `input()`/`output()` y `OnPush`, cada uno con su spec.
3. Un `*.store.ts` con signals, si el componente guarda mucho estado.

No cambies selectores, rutas, textos ni valores de CSS. Haz un componente por commit.

**Hecho cuando:**
- [ ] Cada archivo cumple su meta, o queda anotado el motivo.
- [ ] El `git diff` de los specs de A.1 está **vacío**. Si hubo que tocar uno, cambió el comportamiento: detente y avisa.
- [ ] `max-lines` (hoy 26) y `complexity` (hoy 68) bajan.
- [ ] `code-agent-runner.ts`: sus specs actuales y los del Agente de QA (`src/app/core/ai/qa-agent/*.spec.ts`) pasan sin cambios.

---

## 4. Fase E (opcional, solo si el usuario la pide)

- **OnPush** en los componentes que no lo tienen. Solo donde A.1 cubra el refresco de datos, y uno por commit.
- **Accesibilidad:** unos 105 avisos.
  - `click-events-have-key-events`: 44.
  - `interactive-supports-focus`: 39.
  - `label-has-associated-control`: 22.
  - Usa `<button>` en lugar de `div (click)` y asocia cada `label` a su campo, **sin cambiar el aspecto**.

---

## 5. Verificación final (al cerrar todas las fases)

**La hace el agente:**
- [ ] `tsc` app y spec: 0 errores.
- [ ] `npm run lint`: 0 errores. Anota los *warnings* por regla y compáralos con 565 / 213.
- [ ] `npx ng test --watch=false --browsers=ChromeHeadless --code-coverage`: 0 fallas. Anota cuántas pruebas hay y la cobertura de las 4 pantallas grandes.
- [ ] `npx ng build`: OK. El tamaño inicial no debe pasar de ~700 kB (hoy 686 kB).

**La hace Claude, no el agente:**
- [ ] E2E `e2e/run.js` en el preview nuevo: **18/18**. También cubre la Fase C, porque el preview trae los proxies con sesión.
- [ ] Comparación de textos y capturas de cada pantalla, antes y después de D.

---

## 6. Nota de entrega

Al terminar cada fase, escribe en el mensaje del commit o en la conversación:
1. Qué archivos tocaste.
2. Los resultados de las 5 verificaciones y los números (pruebas, *warnings* por regla, cobertura).
3. Cada `// COMPORTAMIENTO ACTUAL` y cada `eslint-disable`, con su motivo.
4. Qué debe mirar Claude en el preview.
