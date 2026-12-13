-- ============================================================================
-- Normalización de la BD (2026-12-13). No borra datos de prueba:
-- planes, HU, casos, pasos, ejecuciones, riesgos y reportes quedan iguales.
-- Respaldo para revertir: archive/normalize_db_2026_12_restore.sql
-- ============================================================================

BEGIN;

-- A1. Seguridad: el depósito test-evidences (sin uso) dejaba subir, cambiar y
--     borrar archivos a cualquiera sin sesión.
DROP POLICY IF EXISTS "Public Access" ON storage.objects;

-- A2. Vistas sin uso (la app usa v_test_plan_summary).
DROP VIEW IF EXISTS public.test_plan_summaries;
DROP VIEW IF EXISTS public.test_plans_summary;

-- A3. Casos sin orden: se ubican después de los que ya tienen posición,
--     en el orden en que se insertaron.
WITH base AS (
  SELECT user_story_id, COALESCE(MAX(position), -1) AS max_pos
  FROM public.test_cases GROUP BY user_story_id
), sin_orden AS (
  SELECT tc.id, b.max_pos + ROW_NUMBER() OVER (PARTITION BY tc.user_story_id ORDER BY tc.created_at, tc.ctid) AS pos
  FROM public.test_cases tc JOIN base b USING (user_story_id)
  WHERE tc.position IS NULL
)
UPDATE public.test_cases tc SET position = s.pos FROM sin_orden s WHERE tc.id = s.id;

-- D. Tablas de funciones retiradas: se archivan (no se borran) en un esquema
--    que la API de Supabase no expone.
CREATE SCHEMA IF NOT EXISTS legacy_archive;
REVOKE ALL ON SCHEMA legacy_archive FROM PUBLIC, anon, authenticated;

ALTER TABLE IF EXISTS public.refinements         SET SCHEMA legacy_archive;
ALTER TABLE IF EXISTS public.report_images       SET SCHEMA legacy_archive;
ALTER TABLE IF EXISTS public.test_scenario_steps SET SCHEMA legacy_archive;
ALTER TABLE IF EXISTS public.test_scenarios      SET SCHEMA legacy_archive;
ALTER TABLE IF EXISTS public.evidence_hus        SET SCHEMA legacy_archive;
ALTER TABLE IF EXISTS public.serenity_jobs       SET SCHEMA legacy_archive;
ALTER TABLE IF EXISTS public.serenity_connections SET SCHEMA legacy_archive;

-- Funciones de la conexión Serenity por GitHub Actions (la app usa azure_serenity_*).
DROP FUNCTION IF EXISTS public.serenity_create_secret(text, uuid, text, text);
DROP FUNCTION IF EXISTS public.serenity_delete_secret(uuid);
DROP FUNCTION IF EXISTS public.serenity_disconnect_connection(uuid);
DROP FUNCTION IF EXISTS public.serenity_get_connection(uuid);
DROP FUNCTION IF EXISTS public.serenity_get_connection_secret(uuid);
DROP FUNCTION IF EXISTS public.serenity_replace_secret(uuid, text, uuid, text, text);
DROP FUNCTION IF EXISTS public.serenity_upsert_connection(uuid, text, text, text, text, text, text, text, text, text);

COMMIT;
