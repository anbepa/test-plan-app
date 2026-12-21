# Inventario de la base de datos y sus dependencias de Supabase

> Fuente: exportación del esquema `public` hecha por el usuario el 2026-12-21 (tablas, columnas y políticas RLS).
> Es parte de la **Fase 5** de `docs/plan-preparacion-migracion.md`. **No describe cambios a producción:** es el insumo para el futuro backend (Spring Security) y para Flyway.
>
> **Actualizado el 2026-12-21 con el catálogo real de producción** (solo estructura): 19 tablas en `public` + 2 en `code_index`, 63 restricciones, 56 índices, 40 funciones, 1 vista (`v_test_plan_summary`), 15 triggers, 50 políticas RLS en `public` y 8 en Storage, y 4 buckets.
> El esquema completo y probado en un PostgreSQL puro está en `db/flyway/sql/V1__baseline.sql` (ver `db/README.md`).

---

## 1. Tablas (18)

| Tabla | Para qué | Dueño (`user_id`) | Notas para la migración |
|---|---|---|---|
| `test_plans` | Plan de pruebas | obligatorio | Borrado lógico (`is_deleted`). Celda (`cell_name`). |
| `user_stories` | HU del plan | obligatorio | `test_plan_id` admite nulos. `custom_id` = id de la HU en Azure. |
| `test_cases` | Casos de prueba de la HU | obligatorio | — |
| `test_case_steps` | Pasos del caso | obligatorio | — |
| `test_plan_risk_strategies` | Matriz de riesgos (1 por plan) | obligatorio | `test_plan_id` único. Datos en `jsonb`. |
| `perfiles` | Perfil del usuario | `id` = id del usuario de `auth.users` | Tiene `rol` y `username` (el login usa `username`). |
| `plan_executions` | Ejecución de un plan (estado completo en `jsonb`) | obligatorio | `id` es `text`. |
| `test_runs` | Corridas de prueba | obligatorio | `test_plan_id` es **`text`**, mientras que `test_plans.id` es `uuid` (sin FK posible). |
| `azure_connections` | Conexión a Azure DevOps | obligatorio | El secreto está en Vault (`secret_id`). Solo se lee desde el cliente; se escribe por RPC. |
| `azure_serenity_connections` | Conexión al release de Serenity | único | Secreto fuera de la tabla (`token_hint`). |
| `serenity_report_results` | Resultados de reportes Serenity | **admite nulos** | Ver hallazgo H1. |
| `user_cell_lists` | Lista de celdas del usuario | PK | `text[]`. |
| `github_models_connections` | Conexión a GitHub Models | único | Secreto fuera de la tabla. |
| `user_general_sections` | Secciones generales y plantillas | único | `risk_matrix` en `jsonb`. |
| `github_repos_connections` | Conexión a repos de GitHub | único | Secreto fuera de la tabla. |
| `hu_agent_memory` | Memoria del agente HU por HU | obligatorio | `jsonb` grandes (mensajes, notas, archivos revisados). |
| `hu_agent_prompts` | Prompts personalizados del agente HU | PK | — |
| `qa_agent_conversations` | Conversaciones del agente QA | obligatorio | — |
| `qa_agent_actions` | Acciones del agente QA (aprobaciones) | obligatorio | FK a conversaciones con `ON DELETE SET NULL`: al borrar la conversación, la acción se conserva como auditoría. |
| `code_index.repos`, `code_index.lines` | Índice de código del agente (búsqueda con `pg_trgm`) | — | Sin RLS; solo lo usa el servidor. |

---

## 2. Funciones de Supabase que usan las políticas

| Función | Qué significa | Cómo será en el backend |
|---|---|---|
| `auth.uid()` | Id del usuario del JWT de Supabase | `userId` del token corporativo (claim `sub` o `oid`), resuelto en un filtro de Spring Security y puesto en un `CurrentUser`. |
| `is_master_user()` | Usuario "maestro": ve y edita todo. Es verdadero si `perfiles.rol = 'master'` para el usuario actual (`SECURITY DEFINER`). | Rol `MASTER` (desde `perfiles.rol` o un grupo del proveedor de identidad). |
| `legacy_owner_id()` | Dueño de los datos antiguos (antes de multiusuario): todos los usuarios los **leen**, nadie más los edita. Devuelve un UUID **fijo escrito en la función**. | Constante de configuración `app.legacy-owner-id`, usada solo en las lecturas. |
| `handle_new_user_profile()` | Trigger `on_auth_user_created_profile` en `auth.users`: al registrarse, crea el perfil (`perfiles`) con nombre, `username` y rol tomados de los metadatos o del correo. | Caso de uso "primer ingreso": crear el perfil cuando llega un usuario nuevo del proveedor de identidad. |

---

## 3. Reglas de seguridad (RLS) en palabras: serán los filtros del backend

Notación: **U** = usuario actual, **M** = usuario maestro, **L** = dueño heredado (*legacy*).

### 3.1 Datos del plan: `test_plans`, `user_stories`, `test_cases`, `test_case_steps`, `test_plan_risk_strategies`

| Operación | Regla | Rol |
|---|---|---|
| Leer | la fila es de **U**, o es de **L**, o **U** es **M** | `authenticated` |
| Crear | la fila nueva queda a nombre de **U** (o **U** es **M**) | `authenticated` |
| Editar | la fila es de **U** (o **U** es **M**) y sigue siendo de **U** | `authenticated` |
| Borrar | la fila es de **U** (o **U** es **M**) | `authenticated` |

> Consecuencia: los planes heredados se **ven** pero **no se editan**, salvo el maestro. El backend debe devolver 403 al editar un plan heredado (hoy Supabase simplemente no actualiza ninguna fila y no da error).

### 3.2 `perfiles`

| Operación | Regla |
|---|---|
| Leer / crear / editar | `id` = **U**, o **U** es **M** |
| Borrar | **No hay política: nadie puede borrar** desde el cliente |

### 3.3 Tablas solo del usuario (sin maestro ni heredado)

`hu_agent_memory`, `hu_agent_prompts`, `plan_executions`, `qa_agent_conversations`, `test_runs`, `azure_serenity_connections`, `user_cell_lists`, `github_models_connections`, `user_general_sections`, `github_repos_connections`:

- Todas las operaciones (leer, crear, editar, borrar): solo filas con `user_id` = **U**.
- El rol es `public`, pero sin sesión `auth.uid()` es nulo y no ve nada. En el backend: **todo exige autenticación**.

### 3.4 Casos especiales

| Tabla | Regla |
|---|---|
| `qa_agent_actions` | Leer, crear y editar las propias. **Borrar: no hay política** (no se borran desde el cliente). |
| `azure_connections` | **Solo leer** las propias. Crear, editar y desconectar se hace por funciones RPC (`SECURITY DEFINER`) desde `api/`, porque manejan el secreto en Vault. En el backend: solo el servicio de conexiones escribe. |
| `serenity_report_results` | Leer, crear y borrar las propias. **Editar: las propias o las que no tienen dueño** (`user_id IS NULL`). Ver H1. |

---

## 4. Hallazgos (no se corrigen ahora; se deciden antes de la migración)

| # | Hallazgo | Riesgo | Propuesta para el backend |
|---|---|---|---|
| H1 | `serenity_report_results`: cualquier usuario autenticado puede editar filas **sin dueño** (`user_id IS NULL`) y quedárselas, porque el `WITH CHECK` las pasa a su nombre. | Bajo-medio | Que las filas sin dueño las cree y edite solo el proceso del servidor (`serenity-report-azure`), nunca un usuario. |
| H2 | `test_runs.test_plan_id` es `text` y `test_plans.id` es `uuid`: no puede haber FK. | Integridad | En Flyway: columna `uuid` con FK, tras limpiar los valores que no sean uuid válidos. |
| H3 | `test_plans`, `user_stories`, `test_cases`, `test_case_steps` y `test_plan_risk_strategies` tienen FK a `auth.users` con `ON DELETE RESTRICT`; el resto, con `CASCADE`. No se puede borrar un usuario que tenga planes. | Ninguno hoy | Mantener la regla en el backend (no borrar usuarios con planes; desactivarlos). |
| H4 | Mezcla de roles `public` y `authenticated` en las políticas. | Ninguno hoy | En el backend: todo exige autenticación; no hay acceso anónimo a datos. |
| H5 | Muchas columnas `created_at` y `updated_at` admiten nulos en las tablas del plan. | Bajo | `NOT NULL DEFAULT now()` en Flyway, después de rellenar los nulos. |
| H6 | `perfiles` y `qa_agent_actions` no tienen política de borrado. | Ninguno (intencional) | Mantener: sin endpoint de borrado. |
| H7 | Los buckets `test-evidences` y `evidence-analysis` son **públicos**: cualquiera con la URL lee el archivo, sin sesión. Además, `evidence-analysis` tiene una política de lectura pública. | Medio (evidencias pueden tener datos sensibles) | Revisar si todavía se usan. En S3: privados con URL prefirmadas de corta duración. |
| H8 | `legacy_owner_id()` tiene el UUID escrito en el código de la función. | Bajo | En el backend va como configuración, no en código. |
| H9 | Hay 7 funciones distintas que hacen lo mismo (`*_set_updated_at`, `set_updated_at`, `tg_set_updated_at`, `update_updated_at_column`, …). | Ninguno | En el backend, `@PreUpdate` o auditoría de JPA; en Flyway, unificar en una sola función. |

---

## 5. Dependencias de Supabase que hay que reemplazar

| Dependencia | Dónde | Reemplazo futuro |
|---|---|---|
| `auth.users` / `auth.uid()` | Todas las políticas; `perfiles.id` | Tabla propia `app_users` (o `perfiles` como tabla principal) + `CurrentUser` en Spring |
| `is_master_user()`, `legacy_owner_id()` | Tablas del plan, `perfiles` | Rol `MASTER` y la configuración `app.legacy-owner-id` |
| Vault (`secret_id`) y RPC `*_upsert_connection`, `*_get_connection_secret` | Conexiones Azure y GitHub | Gestor de secretos corporativo (AWS Secrets Manager o KMS) y servicio de conexiones |
| RPC `save_complete_test_plan`, `save_hu_scenarios_safe` | Guardado del plan | Caso de uso transaccional en el backend (`@Transactional`) |
| RPC `get_email_by_username`, `is_username_available` | Login y registro | Desaparecen con el proveedor de identidad corporativo; `is_username_available` pasa a ser un endpoint |
| Storage: 4 buckets. Privados: `execution-evidence` (evidencias de ejecución) y `serenity-reports`. Públicos: `test-evidences` y `evidence-analysis`. Regla: cada usuario solo toca la carpeta `<su id>/…` | Evidencias y reportes Serenity | S3 con prefijo `<userId>/` y URL prefirmadas |

---

## 6. Cómo se sacó y cómo se prueba

- La estructura se leyó del catálogo de PostgreSQL de producción con consultas de solo lectura. No se leyeron datos ni secretos, y no se cambió nada.
- `db/flyway/sql/V1__baseline.sql` se aplicó sin errores en un PostgreSQL 16 vacío, con `db/compat/supabase_auth_stub.sql`.
- Resultado: los mismos conteos que en producción, y la prueba `db/tests/rls_smoke.sql` confirma las reglas de la sección 3:
  - el usuario ve lo suyo y lo heredado;
  - no edita lo de otros ni lo heredado;
  - el maestro ve todo;
  - el trigger crea los perfiles.
