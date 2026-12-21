# Plan: calidad del código fuente (pruebas, tipos, proxies y componentes grandes)

> **Para quién es este documento:** un agente de IA que lo implementa en el repo `anbepa/test-plan-app`, rama `feature/35535_optimizarAngular`.
> Léelo completo antes de empezar. Sigue las fases en orden: **una fase = un commit** (o varios sub-commits pequeños, como se indica). Al terminar cada fase, revisa sus **criterios de aceptación** y escribe la **nota de entrega** (sección 8).
>
> **Principio: lo menos intrusivo posible.** No se cambia lo que ve el usuario, ni las consultas a la BD, ni las respuestas de `/api` (salvo la Fase C, que agrega el 401 a dos endpoints). Si un paso obliga a cambiar comportamiento, **no se hace**: se anota en la nota de entrega.
>
> **Orden obligatorio:** A (pruebas) → B (tipos) → C (proxies) → D (partir componentes). **La Fase D no empieza hasta que la Fase A esté aceptada**, porque las pruebas de A son la red de seguridad de D.

---

## Qué puede y qué no puede hacer quien implementa

| Puede | No puede (lo hace Claude, el agente QA de la sesión) |
|---|---|
| Cambiar código, hacer commit y push a `feature/35535_optimizarAngular` | Entrar a Vercel: previews, logs o variables |
| Correr `tsc`, `lint`, `ng test` (Karma en ChromeHeadless) y `ng build` | Probar la app desplegada o con usuarios reales |
| Simular (*mock*) puertos, servicios, `HttpClient` y `fetch` en las pruebas | Conectarse a Supabase o Azure, o pedir tokens o contraseñas |

Después de cada fase, Claude corre el E2E (`e2e/run.js`, 18 verificaciones) y compara las pantallas antes y después. Quien implementa sigue con la siguiente fase solo cuando el usuario lo indique.

---

## 0. Reglas que no se pueden romper

1. **No cambiar el comportamiento visible.** Mismos textos, mismos botones, mismas rutas, mismos datos.
2. **No tocar** `vercel.json`, las variables de Vercel, la base de datos ni `supabase/migrations/`.
3. **No agregar dependencias de producción.**
4. **No subir secretos.** `environment.prod.ts` y `environment.local.ts` están en `.gitignore`.
5. **Al terminar cada fase deben pasar:**
   - `npx tsc -p tsconfig.app.json --noEmit`
   - `npx tsc -p tsconfig.spec.json --noEmit`
   - `npm run lint` (0 errores)
   - `npx ng test --watch=false --browsers=ChromeHeadless`
   - `npx ng build`
6. **Línea base (2026-12-21):** 475 pruebas, 1 falla que ya existía (`TestCaseRefinerComponent should create`, que se arregla en la Fase A). Lint: 0 errores y 667 *warnings*, de los cuales 320 son `no-explicit-any`, 67 `complexity`, 100 `max-lines-per-function`, 25 `max-lines`, 26 `max-params`, 21 `prefer-on-push` y 105 de accesibilidad.
7. **No borrar ni desactivar pruebas**, y no usar `xit`, `fit` ni `pending`.
8. **No hacer merge a `main`.**

---

## 1. Fase A: pruebas de caracterización de las pantallas grandes

**Objetivo:** fijar con pruebas cómo funcionan **hoy** las pantallas principales, sin cambiar su código. Si después algo cambia sin querer, una prueba falla.

### A.0 Arreglar la prueba que ya fallaba

`src/app/features/plan-generator/test-case-refiner/test-case-refiner.component.spec.ts` falla con `No provider for AuthGateway`. Agrega en su `TestBed` los proveedores falsos necesarios (un `AuthGateway` simulado o los puertos que use), **sin tocar el componente**.

### A.1 Pantallas a cubrir (una por sub-commit)

| # | Componente | Líneas (TS / HTML) | Mínimo de pruebas |
|---|---|---|---|
| 1 | `features/execution/plan-execution/plan-execution.component.ts` | 2.556 / 1.704 | 15 |
| 2 | `features/plan-generator/test-case-generator/test-case-generator.component.ts` | 2.400 / 1.332 | 15 |
| 3 | `features/plan-viewer/test-plan-viewer.component.ts` | 1.835 | 12 |
| 4 | `features/settings/configuracion/configuracion.component.ts` | 1.276 / 1.047 | 10 |
| 5 | `features/plan-generator/test-plan-generator/test-plan-generator.component.ts` | 976 | 8 |
| 6 | `features/execution/manual-execution/manual-execution.component.ts` | 947 | 8 |
| 7 | `features/hu-agent/hu-scenarios-view/hu-scenarios-view.component.ts` | 864 | 6 |
| 8 | `features/execution/test-runs/test-runs.component.ts` | 625 | 6 |

### A.2 Cómo escribirlas

- **Simula los puertos de la Fase 1**, no Supabase: `TestPlanPort`, `UserStoryPort`, `TestRunPort`, `EvidenceStoragePort`, `UserSettingsPort`, etc., con `{ provide: XPort, useValue: fake }`. Para los servicios de IA, simula el servicio (`AiUnifiedService`, `DeepSeekClientService`…) y devuelve respuestas fijas.
- Crea **datos de prueba compartidos** en `src/testing/fixtures/` (por ejemplo `plan.fixture.ts` con un plan de 2 HU, 3 casos y pasos, y `execution.fixture.ts`). Un archivo por *fixture*.
- **Qué probar en cada pantalla** (como mínimo):
  1. Se crea y muestra los textos clave con los datos del *fixture* (títulos, contadores, HU, casos).
  2. Estado vacío (sin datos) y estado de error (el puerto devuelve un error): se muestra el mensaje que hoy se muestra.
  3. Cada acción principal llama al servicio o puerto correcto **con los argumentos correctos**. Por ejemplo, guardar, borrar, cambiar el estado de un paso, exportar o filtrar.
  4. La navegación (`Router.navigate`) va a la ruta que hoy va.
  5. Los cálculos visibles: porcentajes, contadores, ordenamiento y filtros.
- Busca los elementos por **texto o rol** (`getByRole`-style con `querySelector` sobre botones y etiquetas). **No agregues** atributos `data-testid` al HTML en esta fase.
- **No uses *snapshots*** de HTML completo: son frágiles. Verifica textos y llamadas concretas.
- Si una prueba revela un error real, **no lo arregles**: escribe la prueba con el comportamiento actual, márcala con un comentario `// COMPORTAMIENTO ACTUAL: …` y anótalo en la nota de entrega.

### A.3 Criterios de aceptación

- Las 8 pantallas tienen su `*.component.spec.ts` con al menos el mínimo de pruebas de la tabla.
- `TestCaseRefinerComponent should create` pasa: **0 fallas** en total.
- `npx ng test --watch=false --code-coverage`: cobertura de líneas de **al menos 40 %** en cada uno de los 4 primeros componentes. Anota los porcentajes en la nota de entrega.
- **Ningún archivo de producción cambió** (`git diff --stat` solo muestra `*.spec.ts` y `src/testing/**`).

---

## 2. Fase B: tipos en el camino de datos y de IA (quitar `any`)

**Objetivo:** que el compilador detecte cuando un dato llega con otra forma. Es clave para la migración al backend Java.

### B.1 Archivos (en este orden; uno o dos por sub-commit)

| Archivo | `any` hoy |
|---|---|
| `features/plan-viewer/test-plan-viewer.component.ts` | 26 |
| `features/execution/manual-execution/manual-execution.component.ts` | 17 |
| `core/ai/deepseek.service.ts` | 16 |
| `core/ai/github-models.service.ts` | 16 |
| `core/export/export-engine.ts` | 16 |
| `core/ai/code-agent-runner.ts` | 15 |
| `features/execution/plan-execution/plan-execution.component.ts` | 13 |
| todo `core/data/**`, `core/database/**`, `core/http/**` y `core/auth/**` | los que haya |

`shared/components/image-editor/` (19) queda **fuera**: maneja eventos del canvas y no está en el camino de datos.

### B.2 Cómo

1. Usa los **tipos que ya existen**: los modelos de `shared/models/` y los tipos de los puertos de `core/data/ports/`. Crea tipos nuevos solo si no existe ninguno, en el archivo del modelo correspondiente (un tipo por concepto).
2. Para respuestas externas (proveedores de IA, Azure), usa `unknown` y **valida la forma** con una función de guarda (`isDeepSeekResponse(x): x is DeepSeekResponse`) en lugar de `as`.
3. **No cambies la lógica.** Si para tipar hace falta cambiar un flujo, deja `// eslint-disable-next-line @typescript-eslint/no-explicit-any -- motivo` y anótalo.
4. Cuando una carpeta quede en 0, sube `@typescript-eslint/no-explicit-any` a **`error`** solo para esa carpeta en `eslint.config.js`, con un bloque `files` propio.
5. Aprovecha para cerrar la suscripción sin limpieza de `features/plan-viewer/general-sections-view/general-sections-view.component.ts` con `takeUntilDestroyed()`.

### B.3 Criterios de aceptación

- Los archivos de la tabla B.1 (salvo `image-editor`) quedan con **0 `any`**, o solo con `eslint-disable` justificados y listados en la nota.
- `no-explicit-any` está en `error` para `core/data/**`, `core/database/**`, `core/http/**`, `core/auth/**` y `core/ai/**`.
- El total de *warnings* `no-explicit-any` baja de 320 a **menos de 150**.
- Las pruebas de la Fase A siguen pasando **sin cambios**.

---

## 3. Fase C: los proxies de IA exigen sesión

**Objetivo:** que nadie sin sesión pueda usar las llaves de DeepSeek y Gemini. Hoy `api/deepseek-proxy.ts` y `api/gemini-proxy.ts` son los únicos 2 de los 13 endpoints que no validan al usuario.

1. Al inicio del *handler* de los dos archivos, valida al usuario con la función que ya usan los demás endpoints:

   ```ts
   import { ApiError, getAuthenticatedUser } from './integrations/azure-devops/_shared';
   // ...
   try {
     await getAuthenticatedUser(req.headers);
   } catch (e) {
     const status = e instanceof ApiError ? e.status : 401;
     return res.status(status).json({ error: 'Unauthorized', userMessage: 'Sesión inválida o expirada. Inicia sesión nuevamente.' });
   }
   ```

   Deja pasar sin validar solo `OPTIONS` (CORS), si el archivo lo maneja.
2. **El resto del endpoint no cambia:** misma forma de respuesta, mismos códigos para los demás errores y mismos reintentos.
3. El front ya envía el token: DeepSeek y GitHub Models por `ownApiFetch` (Fase 3), y Gemini por `HttpClient` con el interceptor. **Comprueba** con una prueba que `gemini-client.service.ts` llama a `apiUrl(API.ai.gemini)`, para que el interceptor le ponga el token.
4. **`local-api-server.js` no se toca** (es solo para desarrollo local).
5. **Pruebas** (en el estilo de `src/app/core/integrations/devops-backend*.spec.ts`, simulando `getAuthenticatedUser` o el cliente de Supabase):
   - sin `Authorization` → 401 y **no** se llama al proveedor de IA;
   - token inválido → 401;
   - token válido → se llama al proveedor y la respuesta es la misma de antes.

**Criterios de aceptación:** las pruebas nuevas pasan; ninguna otra cambia. *(Claude valida después en el preview: con sesión, los agentes funcionan; sin sesión, `curl -X POST <preview>/api/deepseek-proxy` responde 401.)*

---

## 4. Fase D: partir los componentes gigantes (solo con la Fase A aceptada)

**Objetivo:** que ningún archivo sea imposible de mantener, sin cambiar lo que hace.

### D.1 Metas

| Archivo | Hoy | Meta |
|---|---|---|
| `plan-execution.component.ts` / `.html` / `.css` | 2.556 / 1.704 / 2.699 | menos de 800 cada uno |
| `test-case-generator.component.ts` / `.html` / `.css` | 2.400 / 1.332 / 1.919 | menos de 800 cada uno |
| `test-plan-viewer.component.ts` | 1.835 | menos de 800 |
| `configuracion.component.ts` / `.html` | 1.276 / 1.047 | menos de 700 |
| `core/ai/code-agent-runner.ts` | 2.016 | menos de 900 |
| `core/export/export-engine.ts` | 1.560 | menos de 800 |
| `core/database/execution-storage.service.ts` | 1.083 | menos de 700 |

### D.2 Cómo (en este orden de preferencia)

1. **Funciones puras a archivos `*.utils.ts`**, junto al componente: cálculos, formateos, filtros y ordenamientos. Cada una con su prueba unitaria.
2. **Componentes hijos de presentación**: secciones del HTML con su parte de CSS. Reciben datos con `input()` y avisan con `output()`. Llevan `ChangeDetectionStrategy.OnPush` y su propio spec.
3. **Servicios de estado de la pantalla** (`*.store.ts` con `signal`) cuando el componente guarda mucho estado.
4. **No cambies** el selector, las rutas, los `input`/`output` públicos ni los textos del componente original.
5. **Un componente por sub-commit.** Las pruebas de la Fase A de ese componente deben pasar **sin modificarse**. Si hay que tocar una prueba de A, es señal de que cambió el comportamiento: detente y anótalo.
6. Al partir el CSS, **no cambies los valores**; solo mueve reglas al hijo. Los estilos globales (`src/styles.css`) no se tocan.

### D.3 Criterios de aceptación

- Los archivos cumplen las metas de D.1, o quedan anotados con el motivo.
- Las pruebas de la Fase A pasan **idénticas** (`git diff` de esos specs vacío).
- `max-lines` y `complexity` bajan respecto a la línea base. Anota los números.
- *(Claude compara después, en el preview, el texto y las capturas de cada pantalla antes y después.)*

---

## 5. Fase E (opcional, solo si el usuario lo pide): rendimiento y accesibilidad

- `OnPush` en los 21 componentes que no lo tienen, uno por sub-commit, **solo** donde la Fase A tenga pruebas que cubran el refresco de datos.
- Los 105 avisos de accesibilidad: `click-events-have-key-events`, `interactive-supports-focus` y `label-has-associated-control`. Usa `<button>` en lugar de `div (click)` cuando se pueda, y asocia las etiquetas a sus campos. **Sin cambiar el aspecto**: si un `<button>` trae estilos globales, neutralízalos en el CSS del componente.

---

## 6. Orden, tamaño y riesgo

| Fase | Riesgo | Tamaño | Depende de |
|---|---|---|---|
| A. Pruebas de caracterización | Ninguno (solo specs) | L | — |
| B. Tipos | Bajo | M | A recomendable |
| C. Proxies con sesión | Bajo (agrega el 401) | S | — |
| D. Partir componentes | **Medio** | L | **A obligatoria** |
| E. OnPush y accesibilidad | Bajo-medio | M | A |

## 7. Lo que este plan NO hace

- Cambiar la lógica de negocio, los prompts de IA ni los agentes (HU, QA, código).
- Cambiar el backend fuera de los 2 proxies.
- Tocar la base de datos, Storage o Vercel.
- Corregir los errores que encuentren las pruebas de la Fase A. Se anotan y el usuario decide.

## 8. Nota de entrega (por fase)

1. Qué se hizo y qué archivos se tocaron.
2. Resultados de tsc, lint (errores y *warnings* por regla, comparados con la línea base), pruebas (cuántas pasan y fallan) y build. En la Fase A, también la cobertura.
3. Comportamientos actuales raros encontrados (`// COMPORTAMIENTO ACTUAL`) y `eslint-disable` justificados.
4. Riesgos y qué debe probar Claude en el preview.
5. Cómo revertir: los commits de la fase.
