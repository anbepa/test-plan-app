-- ============================================================================
-- Memoria del agente de preguntas de la HU (pantalla "Ver escenarios de prueba").
-- Una fila por usuario y HU (hu_key = ID de la HU, el mismo del generador):
--   * technical_context / code_source / files_reviewed: lo que dejó el agente de
--     código del generador, para que el chat no empiece de cero.
--   * notes: hechos que el agente verificó en el código al responder.
--   * messages: conversación (pregunta / respuesta, sin trazas de herramientas).
-- Solo CREA objetos nuevos; se puede ejecutar más de una vez.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.hu_agent_memory (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  hu_key TEXT NOT NULL,
  technical_context TEXT NOT NULL DEFAULT '',
  code_source JSONB NOT NULL DEFAULT '{}'::jsonb,
  files_reviewed JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes JSONB NOT NULL DEFAULT '[]'::jsonb,
  messages JSONB NOT NULL DEFAULT '[]'::jsonb,
  context_updated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, hu_key)
);

DROP TRIGGER IF EXISTS trg_hu_agent_memory_updated_at ON public.hu_agent_memory;
CREATE TRIGGER trg_hu_agent_memory_updated_at
  BEFORE UPDATE ON public.hu_agent_memory
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.hu_agent_memory ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Usuarios gestionan solo su memoria de agente" ON public.hu_agent_memory;
CREATE POLICY "Usuarios gestionan solo su memoria de agente"
  ON public.hu_agent_memory
  FOR ALL USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);
