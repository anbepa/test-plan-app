-- ============================================================================
-- Privacidad de los planes. Aplicado en producción el 2026-12-22.
--
-- 1. Un usuario normal podía cambiar "rol" en su propio perfil y volverse maestro
--    (leer, editar y borrar los planes de todos). La app no escribe en perfiles:
--    la fila la crea el trigger handle_new_user_profile (SECURITY DEFINER).
--    Quedan editables solo los datos personales, y el rol solo desde el servidor.
-- 2. Los planes de la cuenta heredada (legacy_owner_id) los podían leer todos.
--    Ahora cada usuario lee solo lo suyo; el maestro sigue viendo todo.
--
-- No borra ni modifica filas. Se puede ejecutar más de una vez.
-- ============================================================================
BEGIN;

REVOKE INSERT, UPDATE, DELETE ON public.perfiles FROM PUBLIC, anon, authenticated;
GRANT UPDATE (nombre, avatar_url, username) ON public.perfiles TO authenticated;

ALTER POLICY "test_plans_select_owner_or_legacy" ON public.test_plans
  USING (user_id = auth.uid() OR public.is_master_user());
ALTER POLICY "user_stories_select_owner_or_legacy" ON public.user_stories
  USING (user_id = auth.uid() OR public.is_master_user());
ALTER POLICY "test_cases_select_owner_or_legacy" ON public.test_cases
  USING (user_id = auth.uid() OR public.is_master_user());
ALTER POLICY "test_case_steps_select_owner_or_legacy" ON public.test_case_steps
  USING (user_id = auth.uid() OR public.is_master_user());
ALTER POLICY "risk_select_owner_or_legacy" ON public.test_plan_risk_strategies
  USING (user_id = auth.uid() OR public.is_master_user());

COMMIT;

-- Comprobación: debe devolver 0 filas.
SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND qual ILIKE '%legacy_owner_id%';
