-- ============================================================================
-- Retiro del modo agente.
-- 1) La Matriz de riesgos pasa a user_general_sections (Configuración).
-- 2) Se copian los datos que ya estaban en agent_settings.
-- 3) Se borran las tablas y funciones del agente (corridas, pasos, parámetros,
--    planes protegidos y modelo por etapa). Irreversible.
-- ============================================================================

ALTER TABLE public.user_general_sections
  ADD COLUMN IF NOT EXISTS risk_matrix JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF to_regclass('public.agent_settings') IS NOT NULL THEN
    INSERT INTO public.user_general_sections (user_id, risk_matrix)
    SELECT s.user_id, s.risk_matrix - 'enabled'
    FROM public.agent_settings s
    WHERE s.risk_matrix IS NOT NULL AND s.risk_matrix <> '{}'::jsonb
    ON CONFLICT (user_id) DO UPDATE SET risk_matrix = EXCLUDED.risk_matrix;
  END IF;
END $$;

DROP TABLE IF EXISTS public.agent_run_steps;
DROP TABLE IF EXISTS public.agent_runs;
DROP TABLE IF EXISTS public.agent_settings;
DROP FUNCTION IF EXISTS public.agent_runs_prune();
DROP FUNCTION IF EXISTS public.agent_set_updated_at();
