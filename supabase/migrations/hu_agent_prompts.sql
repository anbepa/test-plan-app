-- ============================================================================
-- Prompts frecuentes del agente de la HU (botones sobre la caja de texto del chat).
-- Una fila por usuario con la lista ordenada: [{ id, label, text, deep }].
-- Sin fila, la app usa los prompts predeterminados; una lista vacía significa "ninguno".
-- Solo CREA objetos nuevos; se puede ejecutar más de una vez.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.hu_agent_prompts (
  user_id UUID PRIMARY KEY DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  prompts JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(prompts) = 'array'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_hu_agent_prompts_updated_at ON public.hu_agent_prompts;
CREATE TRIGGER trg_hu_agent_prompts_updated_at
  BEFORE UPDATE ON public.hu_agent_prompts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.hu_agent_prompts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Usuarios gestionan solo sus prompts del agente" ON public.hu_agent_prompts;
CREATE POLICY "Usuarios gestionan solo sus prompts del agente"
  ON public.hu_agent_prompts
  FOR ALL USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.hu_agent_prompts TO authenticated;
