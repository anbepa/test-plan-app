# Plan: preparar la app para una futura migración (sin migrar)

> **Para quién es este documento:** un agente de IA (o un desarrollador) que lo va a implementar en este repositorio, en la rama `feature/35535_optimizarAngular`.
> Léelo completo antes de empezar. Sigue las fases en orden: **una fase = un commit (o un PR pequeño)**. Al terminar cada fase, revisa sus **criterios de aceptación**.
>
> **Objetivo:** dejar el código listo para que, el día que se decida, se pueda cambiar Supabase y Vercel por **PostgreSQL puro + backend Java/Spring Boot (BFF) + EKS**, cambiando solo "adaptadores" y no pantallas.
> **Hoy NO se migra nada.** La app en producción (https://test-plan-app.vercel.app) debe seguir funcionando igual, con la misma base de datos, las mismas variables de Vercel y las mismas rutas `/api`.

---

## 0. Reglas que no se pueden romper

1. **No cambiar el comportamiento visible.** Toda fase es un *refactor*: las mismas pantallas, los mismos datos, las mismas respuestas de `/api`.
2. **No tocar la base de datos de producción.** Nada de migraciones nuevas en Supabase, ni cambios de RLS, funciones o Storage. Lo de base de datos de este plan se hace **en archivos del repo** y se prueba solo en un PostgreSQL local o temporal (Docker).
3. **No cambiar las variables de entorno de Vercel** ni `vercel.json` (salvo que una fase lo diga explícitamente, y ninguna lo dice).
4. **No agregar dependencias de producción** sin justificarlo en la nota de entrega. Las herramientas solo de desarrollo (por ejemplo `@flyway` vía Docker) no entran al bundle.
5. **No subir secretos:** ni tokens, ni contraseñas, ni cadenas de conexión. Los archivos de ejemplo usan valores ficticios (`<CAMBIAR>`). `src/environments/environment.prod.ts` y `environment.local.ts` están en `.gitignore` y no se suben.
6. **Pruebas siempre verdes:** al final de cada fase deben pasar:
   - `npx tsc -p tsconfig.app.json --noEmit`
   - `npx tsc -p tsconfig.spec.json --noEmit`
   - `npm run lint` (0 errores)
   - `npx ng test --watch=false --browsers=ChromeHeadless`. **Línea base:** 458 pruebas, **1 falla que ya existía** (`TestCaseRefinerComponent should create`). Ninguna prueba nueva puede fallar ni puede aumentar el número de fallas.
   - `npx ng build` (el build de producción debe compilar).
7. **No borrar ni desactivar pruebas** para pasar a verde.
8. **No hacer merge a `main`.** Cada fase se sube a la rama y se valida en el preview de Vercel (lo hace Claude, ver sección 9).
9. **Los agentes de IA (HU, QA, código) no se reescriben.** Se quedan en el navegador (decisión "opción A", ver Fase 7).

---

## 1. Estado actual (revisado en el código de la rama)

### 1.1 Lo que ya está listo (no rehacer)

| Pieza | Archivo | Qué hace |
|---|---|---|
| URL base de la API | `src/app/core/http/api-config.ts` | `API`, `apiBaseUrl()`, `apiUrl()`, `isOwnApiUrl()`. Hoy la base es `/api`; mañana será la URL del BFF. |
| Interceptor de token | `src/app/core/http/auth.interceptor.ts` | Agrega `Authorization: Bearer` a las llamadas `HttpClient` hacia la API propia. Registrado en `app.config.ts`. |
| Sesión única | `src/app/core/auth/session.service.ts` | `getAccessToken()`, `requireAccessToken()`, `authHeaders()`, `refresh`. |
| Guards | `src/app/core/auth/guards/auth.guard.ts`, `guest.guard.ts` | Ya existen. |
| Repositorios | `src/app/core/database/repositories/` | `test-plan`, `user-story`, `test-run`, `qa-agent`. |

### 1.2 Dónde sigue acoplado a Supabase

**Frontend:** `@supabase/supabase-js` se importa en 5 archivos.
- `core/database/supabase-client.service.ts`
- `core/database/database.service.ts`: **1.100 líneas, 41 consultas `.from()` y 2 `rpc`**.
- `core/database/execution-storage-supabase.service.ts`: Storage, bucket `execution-evidence`.
- `core/auth/auth.service.ts`
- `app.component.ts`

**Consultas `.from()` / `.storage` fuera de `core/database`** (esto es lo primero que hay que arreglar):

| Archivo | Tabla o bucket |
|---|---|
| `core/ai/hu-agent.service.ts` | `hu_agent_memory` (3) |
| `core/ai/hu-agent-prompts.service.ts` | `hu_agent_prompts` (3) |
| `core/plan/plan-settings.service.ts` | `user_general_sections` (2) |
| `core/export/serenity-report.service.ts` | `serenity_report_results` (4), bucket `execution-evidence` (4) |
| `core/services/cells-config.service.ts` | usa `SupabaseClientService` directo |
| `core/services/general-sections-config.service.ts` | usa `SupabaseClientService` directo |

**`rpc` en el front:**

| Función | Dónde se llama |
|---|---|
| `save_complete_test_plan` | `database.service.ts:85` |
| `save_hu_scenarios_safe` | `database.service.ts:954` |
| `get_email_by_username` | `auth.service.ts:76` |
| `is_username_available` | `auth.service.ts:117` |

**Autenticación:** `supabase.auth.*` se usa en `auth.service.ts` (`signInWithPassword`, `signUp`, `signOut`, `getSession`, `getUser`, `onAuthStateChange`) y en `session.service.ts`.

**Importan el servicio con nombre "supabase"** (`execution-storage-supabase.service`) 7 consumidores:
- `test-runs.component`, `manual-execution.component`, `plan-execution.component`
- `export.service`, `export-engine`, `serenity-export.service`
- `qa-execution-desk.service`

**`DatabaseService` se inyecta directamente en 17 archivos**, de componentes y servicios.

**`fetch()` directos (8):**

| Archivo | Tipo | Qué hacer |
|---|---|---|
| `core/ai/deepseek-client.service.ts:141` | Streaming SSE a la API propia | Pasar por un helper único (Fase 3) |
| `core/ai/github-models.service.ts:128` | API propia | Helper único |
| `core/ai/code-explorer-agent.service.ts:278` | API propia | Helper único |
| `shared/components/evidence-manager/evidence-manager.component.ts:465` | Descarga de URL firmada de Storage | Pasar por el puerto de Storage |
| `features/execution/plan-execution/plan-execution.component.ts:1826` | Descarga de URL firmada de Storage | Puerto de Storage |
| `core/export/evidence-upload-orchestrator.service.ts:450, 573` | Subida a Azure (`uploadUrl`, dominio externo) | **No tocar** |
| `core/integrations/azure-devops-evidence.service.ts:238` | Subida a Azure (dominio externo) | **No tocar** |

**Backend (`api/`, 24 archivos `.ts`, unas 6.700 líneas):**
- `api/integrations/azure-devops/_shared.ts` y `api/integrations/github-models/_shared.ts` crean cada uno su propio cliente Supabase (código duplicado). Lo usan para validar el JWT del usuario y para llamar RPC de conexiones con secretos, como `azure_upsert_connection` y `github_models_upsert_connection`.
- `api/serenity-report-azure.ts` usa Storage (5 llamadas).
- Endpoints: `deepseek-proxy`, `gemini-proxy`, `serenity-report-azure`, `integrations/azure-devops/{connections, connections/validate, work-items, work-items/import, work-items/[...path], devops/[...path]}`, `integrations/code-agent/[...path]`, `integrations/github-models/[...path]`.

**Base de datos (`supabase/migrations/`):**
- 16 scripts incrementales, sin numeración ni herramienta de versionado.
- **El esquema base no está en el repo.** No hay `CREATE TABLE` de `test_plans`, `user_stories`, etc. Se crearon desde el panel de Supabase.
- 8 scripts usan `auth.uid()` (24 usos) en políticas RLS y funciones.
- Unas 20 funciones SQL: `*_upsert_connection`, `*_get_connection_secret`, `code_index_*`, triggers `*_set_updated_at`, etc.

**Infraestructura:** no hay Dockerfile, ni Nginx, ni manifiestos de Kubernetes, ni Flyway o Liquibase. `environment.ts` se compila dentro del bundle: no hay configuración en tiempo de ejecución.

---

## 2. Arquitectura objetivo en el front (lo que dejan estas fases)

```
features/*  ──>  core/<dominio>/*.service (casos de uso)
                       │  inyecta SOLO puertos (clases abstractas)
                       ▼
            core/data/ports/*.port.ts         ← contratos sin Supabase
                       ▲  provee (app.config.ts)
            core/data/supabase/*.adapter.ts   ← única carpeta que importa @supabase/supabase-js
            (mañana: core/data/http/*.adapter.ts → BFF Java con HttpClient)
```

- **Puerto** = `abstract class` de Angular usada como token de inyección. Un archivo por puerto. Solo tipos del dominio (`TestPlan`, `UserStory`…), nunca tipos de Supabase (`PostgrestError`, `Session`…).
- **Adaptador Supabase** = implementación actual, movida sin cambiar las consultas.
- El día de la migración se escribe `core/data/http/*.adapter.ts` y se cambia **una línea por puerto** en `app.config.ts`.

---

## 3. Fase 0 — Línea base y barandas

**Objetivo:** medir antes de tocar y poner una regla automática que impida volver a acoplar.

1. Ejecuta todas las verificaciones de la regla 6 y anota los resultados en la nota de entrega.
2. Crea la carpeta `src/app/core/data/` con `ports/` y `supabase/` vacías (con `index.ts`).
3. En `eslint.config.js`, agrega `no-restricted-imports` para `@supabase/supabase-js`:
   - **Nivel `warn`** en esta fase (para no romper el lint).
   - Permitido solo en `src/app/core/data/supabase/**`, `src/app/core/auth/supabase/**` y los `*.spec.ts`.
   - Se sube a `error` al terminar la Fase 2.
4. Agrega `docs/migracion/inventario.md`: copia de las tablas de la sección 1.2, que se actualiza al cerrar cada fase.

**Criterios de aceptación:** pruebas iguales a la línea base; el lint muestra los *warnings* esperados y 0 errores.

---

## 4. Fase 1 — Puertos de datos (sacar Supabase de los servicios)

**Objetivo:** nadie fuera de `core/data/supabase/` habla con Supabase para datos o archivos.

### 4.1 Crear los puertos (un archivo por clase)

| Puerto | Métodos (según lo que hoy se usa) | Implementación de hoy |
|---|---|---|
| `TestPlanPort` | los de `TestPlanRepository` + `saveComplete()` (rpc `save_complete_test_plan`) | mover `test-plan.repository.ts` + parte de `database.service.ts` |
| `UserStoryPort` | los de `UserStoryRepository` + `saveScenariosSafe()` (rpc `save_hu_scenarios_safe`) | ídem |
| `TestRunPort` | los de `TestRunRepository` | ídem |
| `QaAgentConversationPort` | los de `qa-agent.repository.ts` | mover |
| `EvidenceStoragePort` | `upload`, `remove`, `signedUrl`, `download(path): Promise<Blob>`, `list` | `execution-storage-supabase.service.ts` |
| `HuAgentMemoryPort` | leer, guardar y borrar memoria | sacar de `hu-agent.service.ts` |
| `HuAgentPromptsPort` | leer y guardar prompts | sacar de `hu-agent-prompts.service.ts` |
| `UserSettingsPort` | `user_general_sections`, configuración de celdas | sacar de `plan-settings.service.ts`, `cells-config.service.ts`, `general-sections-config.service.ts` |
| `SerenityResultsPort` | `serenity_report_results` + archivos del reporte | sacar de `serenity-report.service.ts` |

### 4.2 Pasos

1. Por cada puerto: crea `core/data/ports/<nombre>.port.ts` (clase abstracta) y `core/data/supabase/supabase-<nombre>.adapter.ts`. **Copia las consultas tal cual**: mismas columnas, filtros y orden.
2. Regístralos en `app.config.ts`: `{ provide: TestPlanPort, useClass: SupabaseTestPlanAdapter }`.
3. **`DatabaseService` se queda como fachada:** sus métodos públicos delegan a los puertos. Así sus 17 consumidores no cambian en esta fase.
   - Divide sus 1.100 líneas entre los adaptadores.
   - Meta: `database.service.ts` con menos de 250 líneas y sin `.from(`.
4. `ExecutionStorageService`:
   - Renombra el archivo a `core/database/execution-storage.service.ts`, que inyecta `EvidenceStoragePort`.
   - Deja `execution-storage-supabase.service.ts` reexportando la clase durante una fase, para que los 7 imports sigan funcionando. Luego actualiza los 7 imports y bórralo.
5. Cambia los 2 `fetch(url)` de descarga (`evidence-manager.component.ts:465`, `plan-execution.component.ts:1826`) por `EvidenceStoragePort.download(...)`, o por un método del servicio de ejecución que lo use.
6. `hu-agent.service`, `hu-agent-prompts.service`, `plan-settings.service`, `serenity-report.service`, `cells-config.service` y `general-sections-config.service` deben inyectar **puertos**, no `SupabaseClientService`.
7. Errores: los adaptadores traducen los errores de Supabase a un tipo propio, `DataError` (`code`, `message`, `cause`), en `core/data/data-error.ts`. Revisa que los mensajes que ve el usuario sigan siendo los mismos (busca `error.message` en los consumidores).

### 4.3 Pruebas de código

- Cada adaptador tiene su `*.spec.ts` con un Supabase simulado. Verifica tabla, columnas, filtros y que traduzca el error.
- Los specs existentes que simulaban `SupabaseClientService` en servicios de dominio deben pasar a simular el **puerto**. Es más simple y es parte del objetivo.
- Agrega `core/data/architecture.spec.ts`: recorre la lista de módulos con `import.meta`, o se apoya en la regla de ESLint de la Fase 0, para fallar si alguien vuelve a importar Supabase fuera de `core/data/supabase`. Si es difícil en Karma, basta con la regla de ESLint en nivel `error`.

### 4.4 Criterios de aceptación

- `grep -rn "\.from('" src --include=*.ts | grep -v spec` solo encuentra archivos en `core/data/supabase/`.
- `grep -rn "SupabaseClientService" src --include=*.ts | grep -v spec` solo encuentra `core/data/supabase/**`, `core/auth/supabase/**` y `supabase-client.service.ts`.
- Las pruebas, el lint y el build quedan como la línea base o mejor.
- **Riesgo alto:** esta fase toca el guardado de planes. Hazla en sub-commits por puerto (1.a TestPlan, 1.b UserStory, …) para poder volver atrás uno por uno.

---

## 5. Fase 2 — Autenticación detrás de un puerto

**Objetivo:** que cambiar Supabase Auth por el proveedor de identidad corporativo (Azure AD o Keycloak, con OIDC) sea cambiar un adaptador.

1. Crea `core/auth/auth-gateway.port.ts`:

   ```ts
   export abstract class AuthGateway {
     abstract signIn(username: string, password: string): Promise<AuthUser>;
     abstract signUp(input: SignUpInput): Promise<AuthUser>;
     abstract signOut(): Promise<void>;
     abstract currentUser(): Promise<AuthUser | null>;
     abstract accessToken(forceRefresh?: boolean): Promise<string | null>;
     abstract onChange(listener: (user: AuthUser | null) => void): () => void;
     abstract isUsernameAvailable(username: string): Promise<boolean>;
   }
   ```

   `AuthUser` es un tipo propio (`id`, `username`, `email?`), no la `Session` de Supabase.
2. Crea `core/auth/supabase/supabase-auth.gateway.ts` con todo lo que hoy hacen `auth.service.ts` y `session.service.ts` contra `supabase.auth` y las rpc `get_email_by_username` e `is_username_available`.
3. `AuthService` y `SessionService` delegan en `AuthGateway`. Sus métodos públicos no cambian, así que los guards, el interceptor y los componentes no se tocan.
4. `app.component.ts` deja de importar `@supabase/supabase-js`: lo que necesite lo pide a `AuthService`.
5. Sube la regla de ESLint de la Fase 0 a **`error`**.

**Pruebas de código:** spec del gateway con `supabase.auth` simulado. Los specs de los guards y del interceptor siguen pasando sin cambios.

**Criterios de aceptación:**
- `@supabase/supabase-js` solo se importa en `core/data/supabase/**`, `core/auth/supabase/**` y `supabase-client.service.ts`.
- El lint no tiene warnings de esa regla.
- Login, registro, cierre de sesión y renovación de token funcionan igual en el preview (lo prueba Claude).

---

## 6. Fase 3 — Todas las llamadas a la API propia pasan por un solo camino

**Objetivo:** que el token corporativo y la URL del BFF se pongan en un solo lugar.

1. Crea `core/http/own-api-fetch.ts`, para los casos que necesitan `fetch` (streaming SSE):
   - `ownApiFetch(path, init)` arma la URL con `apiUrl(path)`, pone `Authorization` con `SessionService.requireAccessToken()` y respeta el `AbortSignal`.
   - Úsalo en `deepseek-client.service.ts:141`, `github-models.service.ts:128` y `code-explorer-agent.service.ts:278`.
2. Las subidas a Azure (`evidence-upload-orchestrator.service.ts`, `azure-devops-evidence.service.ts`) van a un dominio externo y **no se tocan**.
3. Revisa los 15 servicios que usan `HttpClient` hacia la API propia. Donde armen el header a mano con `authHeaders()`, **déjalo igual en esta fase**: el interceptor no lo duplica, porque respeta un header que ya existe. Solo documenta la lista en `docs/migracion/inventario.md`.
4. Busca rutas escritas a mano (`'/api/`) fuera de `api-config.ts` y reemplázalas por `apiUrl(API.…)`. Comprueba con `grep -rn "'/api/" src --include=*.ts | grep -v spec`.

**Pruebas de código:** spec de `ownApiFetch` (URL, header, abort, sin sesión → error controlado). Los specs de los clientes de IA siguen pasando.

**Criterios de aceptación:**
- No queda ningún `fetch(` hacia la API propia fuera de `own-api-fetch.ts`.
- No queda ningún `'/api/` escrito a mano fuera de `api-config.ts`.

---

## 7. Fase 4 — Contrato del backend (OpenAPI) y orden en `api/`

**Objetivo:** que el equipo de Java tenga un contrato exacto y que el backend actual quede más simple, **sin cambiar sus respuestas**.

1. Crea `docs/api/openapi.yaml` (OpenAPI 3.1) con **todos** los endpoints actuales:
   - Para las rutas `[...path]`, lee el código y enumera cada sub-ruta real: método, cuerpo, respuesta y errores.
   - Incluye las operaciones de datos de los puertos de la Fase 1 como *endpoints futuros*, marcados `x-status: futuro`. Son las que hoy resuelve Supabase y mañana resolverá el BFF.
2. Define en `docs/api/respuesta-estandar.md` el *wrapper* JSON objetivo (`{ data, error: { code, message }, meta }`) y una tabla que relacione cada respuesta actual con ese wrapper. **No cambies las respuestas actuales**: el wrapper se aplicará en el BFF y el adaptador HTTP del front lo desenvolverá.
3. Refactor sin cambio de comportamiento en `api/`:
   - Crea `api/_lib/supabase-server.ts` con la creación de clientes (`authClient`, `adminClient`) y `verifyUser(token)`, que hoy está duplicada en `azure-devops/_shared.ts` y `github-models/_shared.ts`. Los dos `_shared.ts` la importan.
   - Crea `api/_lib/connection-store.ts`: interfaz `ConnectionStore` (`upsert`, `getSecret`, `disconnect`, `updateStatus`) con la implementación Supabase que llama las rpc actuales.
   - Comprueba que Vercel no publique `api/_lib/` como endpoint: los archivos que empiezan con `_` no se publican; revísalo en el preview.
4. Pruebas: en `src/app/core/integrations/devops-backend-*.spec.ts` ya hay pruebas del backend. Agrega las de `verifyUser` y `ConnectionStore` con Supabase simulado.

**Criterios de aceptación:**
- `openapi.yaml` pasa `npx @redocly/cli lint docs/api/openapi.yaml`, ejecutado con `npx`, sin agregarlo a `package.json`.
- Todos los endpoints del preview responden igual que antes. Claude lo compara.

---

## 8. Fase 5 — Base de datos versionada y portable (solo en el repo)

**Objetivo:** tener el esquema completo en archivos, versionado con Flyway y probado en un PostgreSQL puro, **sin tocar Supabase**.

1. **Esquema base (el paso que falta hoy):**
   - Hay que sacar el esquema actual *solo estructura*: `pg_dump --schema-only --no-owner --no-privileges --schema=public`.
   - **Quien implementa NO tiene credenciales de la base de datos y no debe pedirlas en el chat.** Deja el comando documentado en `db/README.md`. El usuario (o Claude, con acceso autorizado por el usuario) genera el archivo y lo deja en `db/baseline/supabase_public_schema.sql`.
   - Revisa el archivo antes de subirlo: no debe tener datos ni secretos.
2. Estructura de Flyway:

   ```
   db/
     README.md
     baseline/supabase_public_schema.sql   (tal cual sale del dump)
     flyway/
       sql/V1__baseline.sql                (esquema base limpio)
       sql/V2__....sql                     (los 16 scripts actuales, en orden de aplicación, uno por versión)
       flyway.conf.example                 (sin credenciales)
     compat/
       supabase_auth_stub.sql              (schema auth + auth.users + auth.uid() de mentira, SOLO para pruebas locales)
     docker-compose.db.yml                 (postgres:16 + flyway para probar localmente)
   ```

3. Las migraciones actuales de `supabase/migrations/` **no se borran ni se mueven**: Supabase de producción sigue usándolas. `db/flyway` es una copia ordenada para el futuro.
4. **Inventario de dependencias de Supabase** en `docs/migracion/bd-dependencias.md`:
   - Cada **política RLS**: tabla, operación y regla en palabras ("el usuario solo ve sus planes: `user_id = usuario actual`"). Esto será el filtro de Spring.
   - Cada **función SQL** (unas 20): si es lógica de negocio (pasa al backend) o utilitaria (se queda en la BD).
   - Cada **FK a `auth.users`**: con qué se reemplaza (una tabla `app_users` propia).
   - **Storage** (bucket `execution-evidence`): rutas, tamaños y quién lee o escribe. Destino futuro: S3.
5. Prueba local: `docker compose -f db/docker-compose.db.yml up` aplica `compat/supabase_auth_stub.sql` y luego `V1..Vn` en un PostgreSQL vacío, sin errores. Deja el comando en `db/README.md`.
6. **Opcional:** un workflow de GitHub Actions que haga esa prueba en cada push, sin acceso a Supabase. Solo si el usuario lo aprueba, porque hoy no hay CI en el repo.

**Criterios de aceptación:** Flyway aplica todo sin errores en un Postgres vacío; el inventario cubre el 100 % de las políticas, funciones y FK; no hay ningún cambio en Supabase.

---

## 9. Fase 6 — Contenedores y configuración en tiempo de ejecución

**Objetivo:** poder correr el front en Docker/Nginx (y mañana en EKS) sin afectar Vercel.

1. **Configuración en tiempo de ejecución** (necesaria para Kubernetes, donde la misma imagen sirve para varios ambientes):
   - Al iniciar, la app intenta leer `/assets/runtime-config.json` (`apiBaseUrl`, `authMode`, etc.) con `provideAppInitializer`.
   - **Si el archivo no existe o falla, usa `environment.ts` como hoy.** Así Vercel no cambia.
   - `apiBaseUrl()` lee primero la configuración en tiempo de ejecución y luego `environment`.
   - No agregues el archivo a `public/` en el repo, para que Vercel no lo publique.
   - Pruebas: con archivo, sin archivo y con JSON inválido.
2. `Dockerfile` en dos etapas: `node:20` compila con `npx ng build` y `nginx:1.27-alpine` sirve `dist/test-plan-app/browser`.
3. `deploy/nginx/default.conf.template`:
   - Si la ruta no existe, sirve `index.html` (SPA).
   - Caché larga para archivos con hash y `no-store` para `index.html`.
   - `/api/` hace proxy a `${API_UPSTREAM}` (por `envsubst`).
   - Genera `runtime-config.json` desde variables de entorno al arrancar (`deploy/nginx/entrypoint.sh`).
4. `.dockerignore`, y agrega `deploy/`, `db/` y `Dockerfile` a `.vercelignore` si hace falta.
5. **Borradores** de Kubernetes en `deploy/k8s/` (Deployment, Service, ConfigMap, `secret.example.yaml` sin valores). Más adelante, VirtualService y DestinationRule de Istio en `deploy/k8s/istio/`. Marca todo como *borrador*: no se despliega.
6. Prueba local: `docker build` y `docker run -e API_UPSTREAM=https://test-plan-app.vercel.app`. La app carga y el login funciona contra el mismo Supabase.

**Criterios de aceptación:**
- La imagen compila y sirve la app.
- El build de Vercel no cambia (mismo `outputDirectory`, mismo `build-vercel.sh`).
- Sin `runtime-config.json`, la app se comporta exactamente igual.

---

## 10. Fase 7 — Agentes de IA: decisión y frontera

**Decisión: opción A.** Los agentes HU, QA y de código **siguen en el navegador** (LangGraph.js). El backend (hoy Vercel, mañana Spring) solo hace de proxy de IA, guarda secretos y da acceso a datos e integraciones.

Tareas:
1. Comprueba que **toda** llamada a un modelo pase por `GatewayChatModel` → servicio cliente → `apiUrl(API.ai.*)` (o `ownApiFetch`). Ningún agente debe llamar a DeepSeek, Gemini o GitHub directamente.
2. Comprueba que las herramientas (*tools*) de los agentes usen **servicios del dominio o puertos**, nunca Supabase. Con la Fase 1 hecha, debería cumplirse.
3. Documenta en `docs/migracion/agentes.md`:
   - qué endpoints usa cada agente;
   - el límite actual de 60 s por llamada en Vercel y cómo se maneja hoy (consultas de estado periódicas);
   - qué ganaría la opción B (agentes en el backend, con Spring AI o LangGraph4j) si algún día se decide. **No se implementa.**

---

## 11. Fase 8 — Calidad pensando en Sonar (opcional, al final)

1. Activa en ESLint, en nivel `warn`, reglas de complejidad: `complexity` 15, `max-lines` 400 por archivo y `max-lines-per-function` 80. Lista los archivos que las superan (por ejemplo `plan-execution.component.ts`, con más de 1.800 líneas) en `docs/migracion/deuda.md`. **No los partas en esta fase.**
2. La regla de Sonar "sin comentarios en la lógica" aplica al futuro backend Java. **No borres comentarios del código TypeScript actual.**

---

## 12. Orden, tamaño y riesgo

| Fase | Riesgo en producción | Tamaño | Depende de |
|---|---|---|---|
| 0 Línea base y barandas | Ninguno | XS | — |
| 1 Puertos de datos | **Medio** (toca guardado de planes y evidencias) | L | 0 |
| 2 Auth detrás de puerto | **Medio** (login) | M | 1 |
| 3 Un solo camino a la API | Bajo | S | — |
| 4 OpenAPI y orden en `api/` | Bajo | M | 1 |
| 5 BD versionada (solo repo) | Ninguno | M | Esquema base dado por el usuario |
| 6 Docker y configuración en tiempo de ejecución | Bajo | M | 3 |
| 7 Agentes (frontera) | Ninguno | S | 1, 3 |
| 8 Calidad | Ninguno | XS | — |

---

## 13. Reparto de pruebas y nota de entrega

- **Quien implementa** hace las pruebas de código: unitarias (Karma/Jasmine), tsc, lint y build, y garantiza que **no se rompa ninguna prueba existente**.
- **Claude (agente QA de esta sesión)** hace las pruebas funcionales en el **preview de Vercel** de cada fase, con el usuario de pruebas. Prueba login, crear y editar planes, ejecución con evidencias, exportes, agente HU, agente QA y conexiones Azure/GitHub. Respalda y limpia los datos de prueba, y compara contra producción.
- **Nota de entrega por fase** (en la descripción del commit o en el PR):
  1. qué se hizo y qué archivos se tocaron;
  2. resultados de tsc, lint, pruebas (número de pruebas que pasan y que fallan, comparado con la línea base) y build;
  3. riesgos y qué debe probar Claude en el preview;
  4. cómo revertir: los commits de la fase.

## 14. Lo que este plan NO hace (queda para la migración real)

- Crear el backend Java/Spring Boot, Spring Security con el proveedor de identidad corporativo o el *wrapper* JSON real.
- Quitar `@supabase/supabase-js` del proyecto.
- Cambiar la base de datos de producción, RLS, Storage o usuarios.
- Desplegar en EKS o Istio.
- Mover los agentes al backend.
