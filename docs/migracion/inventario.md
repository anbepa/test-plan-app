# Inventario de la migración

> Se actualiza al cerrar cada fase de [plan-preparacion-migracion.md](../plan-preparacion-migracion.md).

## Fase 0 — Línea base

- tsc app/spec OK; lint 0 errores; `ng test` 463 pruebas, 1 falla ya existente (`TestCaseRefinerComponent should create`); build OK (inicial 657,6 kB).
- Regla `@typescript-eslint/no-restricted-imports` (warn) para `@supabase/supabase-js` fuera de `core/data/supabase/**`, `core/auth/supabase/**`, `supabase-client.service.ts` y specs. Warnings iniciales (4): `app.component.ts`, `core/auth/auth.service.ts`, `core/database/database.service.ts`, `core/database/execution-storage-supabase.service.ts`.
- Consultas `.from('` fuera de `core/data/supabase`: `database.service.ts`, `repositories/{test-plan,user-story,test-run}.repository.ts`, `plan/plan-settings.service.ts`, `ai/hu-agent.service.ts`, `ai/hu-agent-prompts.service.ts`, `export/serenity-report.service.ts`.

## Fase 3 — Llamadas a la API propia

### `fetch` a la API propia → `OwnApiFetch` (`core/http/own-api-fetch.ts`)

| Archivo | Ruta | Token |
|---|---|---|
| `core/ai/deepseek-client.service.ts` (stream SSE) | `API.ai.deepseek` | `optional` (igual que el interceptor) |
| `core/ai/github-models.service.ts` (stream SSE) | `API.ai.githubModelsChat` | `required` |
| `core/ai/code-explorer-agent.service.ts` (`streamAgentLlm`) | DeepSeek / GitHub Models | `optional` / `required` |

### `fetch` que NO pasan por `OwnApiFetch`

| Archivo | Motivo |
|---|---|
| `core/export/evidence-upload-orchestrator.service.ts` (2) | Subida a Azure (`uploadUrl`, dominio externo). No se toca. |
| `core/integrations/azure-devops-evidence.service.ts` | Subida a Azure (dominio externo). No se toca. |
| `shared/components/evidence-manager/evidence-manager.component.ts` | Descarga de URL firmada de Storage. Pendiente Fase 1 (`EvidenceStoragePort.download`). |
| `features/execution/plan-execution/plan-execution.component.ts` | Ídem. Pendiente Fase 1. |

### `HttpClient` hacia la API propia que arman `Authorization` a mano (`authHeaders()`)

Se dejan igual: `authInterceptor` no duplica el header si ya viene.

- `core/integrations/azure-repos.service.ts`
- `core/integrations/azure-devops-integration.service.ts`
- `core/integrations/azure-devops-evidence.service.ts`
- `core/integrations/github-models-integration.service.ts`
- `core/ai/code-explorer-agent.service.ts`
- `core/ai/github-models.service.ts`
- `core/export/serenity-report.service.ts`
- `core/export/evidence-upload-orchestrator.service.ts`

Sin header a mano (lo pone el interceptor): `core/ai/deepseek-client.service.ts`, `core/ai/gemini-client.service.ts`, `core/integrations/azure-test-plans.service.ts`, `core/database/repositories/test-run.repository.ts`, `features/execution/plan-execution/plan-execution.component.ts`.

### Rutas `'/api/` escritas a mano

Ninguna en código fuera de `core/http/api-config.ts` (solo quedan menciones en comentarios). Se quitó `environment.geminiApiUrl` (no se usaba). `build-vercel.sh` aún la escribe en `environment.prod.ts`; es inofensivo.

## Fase 1: puertos de datos

Todos los accesos a tablas y Storage pasan por puertos (`core/data/ports`) con su adaptador Supabase (`core/data/supabase`), registrados en `provideSupabaseData()`.

| Puerto | Tablas / recursos | Consumidores |
| --- | --- | --- |
| `TestPlanPort` | `test_plans`, rpc `save_complete_test_plan`, `risk_strategies` | `DatabaseService` (fachada) |
| `UserStoryPort` | `user_stories`, `test_cases`, `test_case_steps`, rpc `save_hu_scenarios_safe` | `DatabaseService` |
| `TestRunPort` | `test_runs` | ejecución, test-runs, QA desk |
| `QaAgentConversationPort` | conversaciones del agente QA | `QaAgentService`, QA desk |
| `HuAgentMemoryPort` / `HuAgentPromptsPort` | `hu_agent_memory`, prompts por usuario | `HuAgentService`, `HuAgentPromptsService` |
| `UserSettingsPort` | matriz de riesgos, secciones generales, células | servicios de configuración |
| `SerenityResultsPort` | `serenity_report_results` + bundles | `SerenityReportService` |
| `EvidenceStoragePort` / `ExecutionRecordsPort` | bucket `execution-evidence`, `plan_executions` | `ExecutionStorageService` |

Verificación: `grep -rn "\.from('" src` (sin specs) solo aparece en `core/data/supabase`; `SupabaseClientService` solo en `core/data/supabase`, `core/auth` y su propio archivo. Errores: `DataError` conserva `code`, `details`, `hint` y `name`.

Pendiente para Fase 2: `app.component.ts` y `auth.service.ts` aún importan `@supabase/supabase-js`.

## Fase 2: puerto de identidad

`AuthGateway` (`core/auth/auth-gateway.port.ts`) cubre sesión, refresco, usuario, login, registro, cierre de sesión, eventos y las rpc `get_email_by_username` / `is_username_available`. Implementación: `core/auth/supabase/supabase-auth.gateway.ts`, registrada con `provideSupabaseAuth()` en `app.config.ts`.

`AuthService` y `SessionService` delegan en el gateway sin cambiar su API pública (`Session`/`User` quedan como alias de `AuthSession`/`AuthUser`). La regla ESLint pasa a `error` y también prohíbe importar `supabase-client.service` fuera de los adaptadores. Resultado: 0 imports de `@supabase/supabase-js` fuera de `core/data/supabase`, `core/auth/supabase` y el cliente.

## Fase 5: carpetas por capas

El código se movió con `git mv` (se conserva la historia) y los contratos `XxxPort` pasaron a `XxxGateway`. Alias nuevos: `@domain/*`, `@infrastructure/*` y `@modules/*` (se quitó `@features/*`).

| Antes | Después |
| --- | --- |
| `core/data/ports/<x>.port.ts` | `domain/models/<x>/gateway/<x>.gateway.ts` |
| `core/auth/auth-gateway.port.ts` | `domain/models/auth/gateway/auth.gateway.ts` |
| `core/data/data-error*` | `domain/models/common/data-error*` |
| `shared/models/*` | `domain/models/*` |
| `core/plan`, `core/execution`, `core/database` | `domain/usecases/{plan,execution,data}` |
| Sincronización y configuración de `core/services` (`hu-sync`, `execution-plan-sync`, `cells-config`, `general-sections-config`) | `domain/usecases/settings-sync` |
| `core/data/supabase`, `core/database/supabase-client.service.ts` | `infrastructure/driven-adapters/supabase` |
| `core/auth/supabase` | `infrastructure/driven-adapters/supabase-auth` |
| `core/integrations` | `infrastructure/driven-adapters/integrations` |
| `core/export` | `infrastructure/helpers/export` |
| `features/*` | `modules/*` |

`src/app/ui` y el resto de `core` y `shared` se quedan donde están. Las secciones anteriores usan las rutas de antes del movimiento.

Reglas de ESLint: `domain` no importa `@infrastructure`, `@modules`, `@ui` ni `@supabase` (error). Excepciones escritas, porque orquestan exportación, Azure y Serenity: `qa-plan-desk.service.ts`, `qa-scenario-workbench.service.ts`, `risk-matrix-upload.service.ts` y `qa-execution-desk.service.ts`. No se crearon contratos para ellas: la carga inicial subía de 634 a 686 kB. `no-explicit-any` sigue en `error` en `core`, `shared`, `domain`, `infrastructure` y `ui`.

### Contratos registrados por ruta

Los 4 servicios del dominio que eran excepción (`qa-plan-desk`, `qa-scenario-workbench`, `risk-matrix-upload` y `qa-execution-desk`) ya usan contratos: `ScenarioExportGateway`, `WorkItemGateway`, `RiskMatrixGateway` y `SerenityReportGateway`, en `domain/models/<x>/gateway/`. Se registran en `modules/qa-agent/qa-agent.providers.ts`, en la ruta del Agente de QA, y no en `app.config.ts`: así viajan con esa pantalla y la carga inicial no crece. El dominio ya no tiene excepciones en `eslint.config.js`.

**Regla:** un contrato que solo usa un módulo se registra en los `providers` de la ruta de ese módulo, no en `app.config.ts`. Solo van en `app.config.ts` los que usan varias pantallas o el arranque.

## Back separado de Vercel

`api/` corre igual en Vercel, en local y en Docker (`server/app.ts`). Las rutas leen la petición y responden; las reglas están en `api/_usecases/` y el acceso a Supabase en `api/_adapters/supabase/`.

### Pendiente para cuando el back salga de Vercel

- **`GET work-items/{id}/get-upload-config` devuelve la credencial del propio usuario** (`authHeader`, su PAT de Azure DevOps en Basic) para que el navegador suba archivos grandes directo a Azure. Es a propósito, por el límite de 4,5 MB del cuerpo en Vercel. Fuera de Vercel, el archivo debe pasar por el back y esta ruta debe dejar de entregar la credencial.
