-- ============================================================================
-- Modo agente: corridas del agente que crea y publica el plan de pruebas de una
-- HU de punta a punta (HU -> escenarios -> aprobación -> plan Azure -> riesgos
-- -> secciones generales -> publicación -> verificación).
--
-- Independiente de las tablas del gestor de planes (test_plans, user_stories…).
-- Solo texto/JSON (sin imágenes): ~20-60 KB por corrida. Se conservan las
-- últimas 30 corridas por usuario (trigger de poda) para no crecer sin límite
-- en la capa gratuita de Supabase.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Parámetros del agente (uno por usuario). Nada de esto va fijo en el código.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.agent_settings (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  -- Valores que se escriben en el plan de Azure (pestañas Performance / Check List).
  -- field_values: { "<referenceName del campo en Azure>": "<valor>" }
  field_values JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- Etiquetas legibles de esos campos (solo para la pantalla).
  field_labels JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- Planes que el agente nunca modifica (p. ej. el plan guía).
  protected_plan_ids TEXT[] NOT NULL DEFAULT '{}',
  -- Puntaje mínimo del juez para aprobar solo en modo desatendido.
  auto_approve_threshold SMALLINT NOT NULL DEFAULT 85
    CHECK (auto_approve_threshold BETWEEN 50 AND 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Corridas
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.agent_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  hu_id TEXT NOT NULL,
  azure_plan_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'unattended' CHECK (mode IN ('unattended', 'supervised')),
  status TEXT NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'waiting_approval', 'paused', 'failed', 'completed', 'cancelled')),
  current_step TEXT,
  hu_title TEXT,
  judge_score SMALLINT,
  -- Estado compartido entre pasos (HU, criterios, escenarios aprobados, riesgos…).
  context JSONB NOT NULL DEFAULT '{}'::jsonb,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS agent_runs_user_created_idx
  ON public.agent_runs (user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Pasos (nodos del tablero)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.agent_run_steps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES public.agent_runs(id) ON DELETE CASCADE,
  user_id UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  step_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'running', 'done', 'failed', 'skipped', 'waiting')),
  attempt SMALLINT NOT NULL DEFAULT 0,
  summary TEXT,
  output JSONB,
  log TEXT[] NOT NULL DEFAULT '{}',
  error TEXT,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  UNIQUE (run_id, step_key)
);

CREATE INDEX IF NOT EXISTS agent_run_steps_run_idx ON public.agent_run_steps (run_id);
CREATE INDEX IF NOT EXISTS agent_run_steps_user_idx ON public.agent_run_steps (user_id);

-- ---------------------------------------------------------------------------
-- updated_at
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agent_set_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_agent_runs_updated_at ON public.agent_runs;
CREATE TRIGGER trg_agent_runs_updated_at
  BEFORE UPDATE ON public.agent_runs
  FOR EACH ROW EXECUTE FUNCTION public.agent_set_updated_at();

-- Matriz de Riesgos (pestaña Riesgos del plan): { enabled, appCode, repositoryName, repositoryTable, responsible }.
ALTER TABLE public.agent_settings
  ADD COLUMN IF NOT EXISTS risk_matrix JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Modelo de Copilot por etapa: { "criteria": "gpt-4o-mini", ... }; vacío = el de la conexión.
ALTER TABLE public.agent_settings
  ADD COLUMN IF NOT EXISTS stage_models JSONB NOT NULL DEFAULT '{}'::jsonb;

DROP TRIGGER IF EXISTS trg_agent_settings_updated_at ON public.agent_settings;
CREATE TRIGGER trg_agent_settings_updated_at
  BEFORE UPDATE ON public.agent_settings
  FOR EACH ROW EXECUTE FUNCTION public.agent_set_updated_at();

-- ---------------------------------------------------------------------------
-- Poda: solo las últimas 30 corridas por usuario (los pasos caen en cascada).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agent_runs_prune()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  DELETE FROM public.agent_runs
  WHERE user_id = NEW.user_id
    AND id IN (
      SELECT id FROM public.agent_runs
      WHERE user_id = NEW.user_id
      ORDER BY created_at DESC
      OFFSET 30
    );
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_agent_runs_prune ON public.agent_runs;
CREATE TRIGGER trg_agent_runs_prune
  AFTER INSERT ON public.agent_runs
  FOR EACH ROW EXECUTE FUNCTION public.agent_runs_prune();

-- ---------------------------------------------------------------------------
-- RLS: cada usuario solo ve y modifica lo suyo.
-- ---------------------------------------------------------------------------
ALTER TABLE public.agent_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_run_steps ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "agent_settings_own" ON public.agent_settings;
CREATE POLICY "agent_settings_own" ON public.agent_settings
  FOR ALL TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "agent_runs_own" ON public.agent_runs;
CREATE POLICY "agent_runs_own" ON public.agent_runs
  FOR ALL TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "agent_run_steps_own" ON public.agent_run_steps;
CREATE POLICY "agent_run_steps_own" ON public.agent_run_steps
  FOR ALL TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);
