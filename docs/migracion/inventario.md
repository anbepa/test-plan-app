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
