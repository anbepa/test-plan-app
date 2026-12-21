-- ============================================================================
-- Agente de QA (pantalla "Agente de QA").
--   * qa_agent_conversations: una fila por conversación (mensajes y contexto: hechos, dominios
--     y HU activa). Sin trazas de herramientas.
--   * qa_agent_actions: auditoría de acciones de escritura / peligrosas (se usa desde la Fase 3).
-- RLS por user_id. Solo CREA objetos nuevos; se puede ejecutar más de una vez.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.qa_agent_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'Conversación',
  messages JSONB NOT NULL DEFAULT '[]'::jsonb,
  context JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_qa_agent_conversations_user_updated
  ON public.qa_agent_conversations (user_id, updated_at DESC);

DROP TRIGGER IF EXISTS trg_qa_agent_conversations_updated_at ON public.qa_agent_conversations;
CREATE TRIGGER trg_qa_agent_conversations_updated_at
  BEFORE UPDATE ON public.qa_agent_conversations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.qa_agent_conversations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Usuarios gestionan solo sus conversaciones del agente de QA" ON public.qa_agent_conversations;
CREATE POLICY "Usuarios gestionan solo sus conversaciones del agente de QA"
  ON public.qa_agent_conversations
  FOR ALL USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE TABLE IF NOT EXISTS public.qa_agent_actions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  conversation_id UUID REFERENCES public.qa_agent_conversations(id) ON DELETE SET NULL,
  tool TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('write', 'danger')),
  args JSONB NOT NULL DEFAULT '{}'::jsonb,
  args_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'executed', 'failed', 'expired')),
  result JSONB,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at TIMESTAMPTZ,
  executed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_qa_agent_actions_conversation
  ON public.qa_agent_actions (conversation_id);
CREATE INDEX IF NOT EXISTS idx_qa_agent_actions_user_created
  ON public.qa_agent_actions (user_id, created_at DESC);

ALTER TABLE public.qa_agent_actions ENABLE ROW LEVEL SECURITY;

-- La auditoría no se borra ni se reescribe desde el cliente: solo insertar, leer y actualizar el estado.
DROP POLICY IF EXISTS "Usuarios leen sus acciones del agente de QA" ON public.qa_agent_actions;
CREATE POLICY "Usuarios leen sus acciones del agente de QA"
  ON public.qa_agent_actions FOR SELECT USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Usuarios registran sus acciones del agente de QA" ON public.qa_agent_actions;
CREATE POLICY "Usuarios registran sus acciones del agente de QA"
  ON public.qa_agent_actions FOR INSERT WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Usuarios actualizan sus acciones del agente de QA" ON public.qa_agent_actions;
CREATE POLICY "Usuarios actualizan sus acciones del agente de QA"
  ON public.qa_agent_actions FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
