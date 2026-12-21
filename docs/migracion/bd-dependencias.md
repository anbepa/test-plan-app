# Inventario de la base de datos y sus dependencias de Supabase

> Fuente: exportación del esquema `public` hecha por el usuario el 2026-12-21 (tablas, columnas y políticas RLS).
> Es parte de la **Fase 5** de `docs/plan-preparacion-migracion.md`. **No describe cambios a producción:** es el insumo para el futuro backend (Spring Security) y para Flyway.
>
> **Falta completar** (no venía en la exportación): llaves foráneas, valores por defecto, índices, `CHECK`, triggers, el cuerpo de las funciones SQL, las políticas de Storage y las tablas `code_index*` y `code_context_cache`. La consulta para sacarlos está en la sección 6.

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
| `qa_agent_actions` | Acciones del agente QA (aprobaciones) | obligatorio | FK a conversaciones **sin borrado en cascada**: hay que borrar primero las acciones o ponerles `conversation_id` en nulo. |

---

## 2. Funciones de Supabase que usan las políticas

| Función | Qué significa | Cómo será en el backend |
|---|---|---|
| `auth.uid()` | Id del usuario del JWT de Supabase | `userId` del token corporativo (claim `sub` o `oid`), resuelto en un filtro de Spring Security y puesto en un `CurrentUser`. |
| `is_master_user()` | Usuario "maestro": ve y edita todo | Rol `MASTER` (por ejemplo, `perfiles.rol` o un grupo del proveedor de identidad). **Falta el cuerpo de la función** para saber cómo decide. |
| `legacy_owner_id()` | Dueño de los datos antiguos (antes de multiusuario): todos los usuarios los **leen**, nadie más los edita | Constante de configuración `app.legacy-owner-id`, usada solo en las lecturas. **Falta el cuerpo** para saber el valor y cómo se obtiene. |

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
| H3 | `qa_agent_actions.conversation_id` sin `ON DELETE`: no se puede borrar una conversación que tenga acciones. | Funcional | Decidir: `ON DELETE SET NULL` (conservar la auditoría) o `CASCADE`. |
| H4 | Mezcla de roles `public` y `authenticated` en las políticas. | Ninguno hoy | En el backend: todo exige autenticación; no hay acceso anónimo a datos. |
| H5 | Muchas columnas `created_at` y `updated_at` admiten nulos en las tablas del plan. | Bajo | `NOT NULL DEFAULT now()` en Flyway, después de rellenar los nulos. |
| H6 | `perfiles` y `qa_agent_actions` no tienen política de borrado. | Ninguno (intencional) | Mantener: sin endpoint de borrado. |

---

## 5. Dependencias de Supabase que hay que reemplazar

| Dependencia | Dónde | Reemplazo futuro |
|---|---|---|
| `auth.users` / `auth.uid()` | Todas las políticas; `perfiles.id` | Tabla propia `app_users` (o `perfiles` como tabla principal) + `CurrentUser` en Spring |
| `is_master_user()`, `legacy_owner_id()` | Tablas del plan, `perfiles` | Rol `MASTER` y la configuración `app.legacy-owner-id` |
| Vault (`secret_id`) y RPC `*_upsert_connection`, `*_get_connection_secret` | Conexiones Azure y GitHub | Gestor de secretos corporativo (AWS Secrets Manager o KMS) y servicio de conexiones |
| RPC `save_complete_test_plan`, `save_hu_scenarios_safe` | Guardado del plan | Caso de uso transaccional en el backend (`@Transactional`) |
| RPC `get_email_by_username`, `is_username_available` | Login y registro | Desaparecen con el proveedor de identidad corporativo; `is_username_available` pasa a ser un endpoint |
| Storage, bucket `execution-evidence` | Evidencias y reportes Serenity | S3 con URL prefirmadas |

---

## 6. Lo que falta sacar (consulta para el SQL Editor de Supabase)

Se ejecuta en **Supabase → SQL Editor**. Es solo lectura y no devuelve datos de las tablas ni secretos.

```sql
-- 1) Llaves foráneas
select conrelid::regclass as tabla, conname, pg_get_constraintdef(oid) as definicion
from pg_constraint where connamespace = 'public'::regnamespace and contype in ('f','c','u')
order by 1, 2;

-- 2) Valores por defecto
select table_name, column_name, column_default
from information_schema.columns
where table_schema = 'public' and column_default is not null
order by 1, 2;

-- 3) Índices
select tablename, indexname, indexdef from pg_indexes where schemaname = 'public' order by 1, 2;

-- 4) Funciones (definición completa)
select p.proname, pg_get_functiondef(p.oid) as definicion
from pg_proc p where p.pronamespace = 'public'::regnamespace order by 1;

-- 5) Triggers
select tgrelid::regclass as tabla, tgname, pg_get_triggerdef(oid) as definicion
from pg_trigger where not tgisinternal and tgrelid::regclass::text not like 'storage.%'
order by 1, 2;

-- 6) Políticas de Storage
select policyname, cmd, roles, qual, with_check from pg_policies where schemaname = 'storage' order by 1;

-- 7) Tablas que no venían en la exportación
select table_name from information_schema.tables where table_schema = 'public' order by 1;
```

> Antes de pegar el resultado de la consulta 4, revisa que ninguna función tenga un valor secreto escrito dentro. No debería: los secretos están en Vault.
