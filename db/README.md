# Base de datos versionada (preparación para la migración)

**No se usa en producción.** Producción sigue en Supabase con `supabase/migrations/`. Esta carpeta es el esquema en PostgreSQL puro, versionado con Flyway, para el futuro backend.

| Archivo | Qué es |
|---|---|
| `flyway/sql/V1__baseline.sql` | Esquema completo de producción (schemas `public` y `code_index`), sacado del catálogo el 2026-12-21, con los permisos del 2026-12-22: 19 tablas, 63 restricciones, 56 índices, 40 funciones, 1 vista, 15 triggers y 50 políticas RLS. Solo estructura, sin datos. |
| `compat/supabase_auth_stub.sql` | Imitación mínima de Supabase (`auth.users`, `auth.uid()`, `vault.*`, roles `anon`, `authenticated` y `service_role`). **Solo para pruebas locales.** Desaparece cuando el backend reemplace RLS y Vault. |
| `tests/rls_smoke.sql` | Prueba de humo: el usuario A ve y edita solo lo suyo, no puede cambiarse el rol, y el maestro ve todo. |
| `docker-compose.db.yml` | Levanta PostgreSQL 16 y el stub, y aplica Flyway. |
| `flyway/flyway.conf.example` | Configuración de ejemplo sin credenciales. |

## Probar localmente

```bash
docker compose -f db/docker-compose.db.yml up --abort-on-container-exit flyway
docker compose -f db/docker-compose.db.yml exec -T db psql -U postgres -d testplan -f - < db/tests/rls_smoke.sql
docker compose -f db/docker-compose.db.yml down -v
```

Sin Docker (PostgreSQL 16 instalado): crea una base vacía, aplica `compat/supabase_auth_stub.sql`, luego `flyway/sql/V1__baseline.sql`, y luego `tests/rls_smoke.sql`.

**Resultado esperado de la prueba de humo:**
- `A ve: de A`
- `A edita B -> filas: 0`
- `A edita legacy -> 0`
- Un error `permission denied for table perfiles` (es lo esperado) y `A es maestro: false`
- `A cambia su nombre: Ana`
- `Maestro ve: 3`
- `perfiles creados por trigger: 4`

## Regenerar el esquema base

Si cambia producción antes de migrar, se vuelve a sacar **solo la estructura** con `pg_dump --schema-only --no-owner --no-privileges -n public -n code_index` (o desde el catálogo) y se reemplaza `V1__baseline.sql` **mientras Flyway no se haya usado en ningún ambiente**. Después, todo cambio va en `V2__…`, `V3__…`.

## Lo que se deja fuera a propósito

- El schema `legacy_archive` (7 tablas antiguas archivadas) y la vista o datos de otros schemas de Supabase (`storage`, `realtime`, …).
- Los 4 buckets de Storage (`test-evidences`, `evidence-analysis`, `serenity-reports`, `execution-evidence`) y sus políticas: están documentados en el Anexo A de `docs/plan-preparacion-migracion.md` y pasan a S3.
- Las funciones de `pg_trgm` aparecen en `public` en la base local porque la extensión se crea ahí. En Supabase viven en el schema `extensions`.
