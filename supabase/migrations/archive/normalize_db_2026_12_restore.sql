-- ============================================================================
-- Respaldo (2026-12-13): definiciones retiradas por normalize_db_2026_12.sql.
-- Para restaurar: mover las tablas de legacy_archive a public y ejecutar esto.
-- ============================================================================

CREATE OR REPLACE VIEW public.test_plan_summaries AS
SELECT id,
    title,
    created_at,
    updated_at,
    cell_name,
    team,
    repository_link,
    user_id,
    ( SELECT count(*) AS count
           FROM user_stories us
          WHERE (us.test_plan_id = tp.id)) AS hu_count,
    ( SELECT count(*) AS count
           FROM (test_cases tc
             JOIN user_stories us ON ((tc.user_story_id = us.id)))
          WHERE (us.test_plan_id = tp.id)) AS case_count,
    ( SELECT count(*) AS count
           FROM ((test_case_steps tcs
             JOIN test_cases tc ON ((tcs.test_case_id = tc.id)))
             JOIN user_stories us ON ((tc.user_story_id = us.id)))
          WHERE (us.test_plan_id = tp.id)) AS step_count,
    ( SELECT us.sprint
           FROM user_stories us
          WHERE ((us.test_plan_id = tp.id) AND (us.sprint IS NOT NULL) AND ((us.sprint)::text <> ''::text))
          GROUP BY us.sprint
          ORDER BY (count(*)) DESC
         LIMIT 1) AS main_sprint
   FROM test_plans tp;

CREATE OR REPLACE VIEW public.test_plans_summary AS
SELECT tp.id,
    tp.title,
    tp.repository_link,
    tp.created_at,
    tp.updated_at,
    count(DISTINCT us.id) AS user_stories_count,
    count(DISTINCT tc.id) AS test_cases_count
   FROM ((test_plans tp
     LEFT JOIN user_stories us ON ((tp.id = us.test_plan_id)))
     LEFT JOIN test_cases tc ON ((us.id = tc.user_story_id)))
  WHERE (tp.is_deleted = false)
  GROUP BY tp.id, tp.title, tp.repository_link, tp.created_at, tp.updated_at
  ORDER BY tp.updated_at DESC;

-- Funciones de la conexión Serenity por GitHub Actions (serenity_connections)
CREATE OR REPLACE FUNCTION public.serenity_create_secret(p_personal_access_token text, p_user_id uuid, p_repository_owner text, p_repository_name text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_secret_id UUID;
  v_secret_name TEXT;
BEGIN
  IF p_personal_access_token IS NULL OR LENGTH(TRIM(p_personal_access_token)) = 0 THEN
    RAISE EXCEPTION 'El token de GitHub es obligatorio';
  END IF;

  v_secret_name := format(
    'serenity_pat_%s_%s_%s',
    COALESCE(p_user_id::TEXT, 'unknown'),
    COALESCE(p_repository_owner, 'owner'),
    COALESCE(p_repository_name, 'repo')
  );

  -- Firma compatible con todas las versiones de Supabase Vault
  SELECT vault.create_secret(
    p_personal_access_token,
    v_secret_name,
    'Serenity GitHub PAT'
  ) INTO v_secret_id;

  RETURN v_secret_id;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.serenity_delete_secret(p_secret_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF p_secret_id IS NULL THEN
    RETURN;
  END IF;

  DELETE FROM vault.secrets WHERE id = p_secret_id;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.serenity_disconnect_connection(p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_secret_id UUID;
BEGIN
  SELECT sc.secret_id
    INTO v_secret_id
  FROM public.serenity_connections sc
  WHERE sc.user_id = p_user_id
  ORDER BY sc.updated_at DESC
  LIMIT 1;

  DELETE FROM public.serenity_connections
  WHERE user_id = p_user_id;

  PERFORM public.serenity_delete_secret(v_secret_id);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.serenity_get_connection(p_user_id uuid)
 RETURNS TABLE(id uuid, user_id uuid, github_username text, repository_owner text, repository_name text, workflow_file_name text, branch text, repository_url text, workflow_name text, status text, token_hint text, last_validated_at timestamp with time zone, updated_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  RETURN QUERY
  SELECT
    sc.id,
    sc.user_id,
    sc.github_username,
    sc.repository_owner,
    sc.repository_name,
    sc.workflow_file_name,
    sc.branch,
    sc.repository_url,
    sc.workflow_name,
    sc.status,
    sc.token_hint,
    sc.last_validated_at,
    sc.updated_at
  FROM public.serenity_connections sc
  WHERE sc.user_id = p_user_id
  ORDER BY sc.updated_at DESC
  LIMIT 1;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.serenity_get_connection_secret(p_user_id uuid)
 RETURNS TABLE(id uuid, user_id uuid, github_username text, repository_owner text, repository_name text, workflow_file_name text, branch text, repository_url text, workflow_name text, status text, token_hint text, last_validated_at timestamp with time zone, updated_at timestamp with time zone, secret_id uuid, personal_access_token text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  RETURN QUERY
  SELECT
    sc.id,
    sc.user_id,
    sc.github_username,
    sc.repository_owner,
    sc.repository_name,
    sc.workflow_file_name,
    sc.branch,
    sc.repository_url,
    sc.workflow_name,
    sc.status,
    sc.token_hint,
    sc.last_validated_at,
    sc.updated_at,
    sc.secret_id,
    ds.decrypted_secret AS personal_access_token
  FROM public.serenity_connections sc
  JOIN vault.decrypted_secrets ds ON ds.id = sc.secret_id
  WHERE sc.user_id = p_user_id
  ORDER BY sc.updated_at DESC
  LIMIT 1;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.serenity_replace_secret(p_old_secret_id uuid, p_personal_access_token text, p_user_id uuid, p_repository_owner text, p_repository_name text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_new_secret_id UUID;
BEGIN
  IF p_old_secret_id IS NOT NULL THEN
    DELETE FROM vault.secrets WHERE id = p_old_secret_id;
  END IF;

  v_new_secret_id := public.serenity_create_secret(
    p_personal_access_token,
    p_user_id,
    p_repository_owner,
    p_repository_name
  );

  RETURN v_new_secret_id;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.serenity_upsert_connection(p_user_id uuid, p_github_username text, p_repository_owner text, p_repository_name text, p_workflow_file_name text, p_branch text, p_repository_url text, p_workflow_name text, p_personal_access_token text, p_status text DEFAULT 'connected'::text)
 RETURNS TABLE(id uuid, user_id uuid, github_username text, repository_owner text, repository_name text, workflow_file_name text, branch text, repository_url text, workflow_name text, secret_id uuid, status text, token_hint text, last_validated_at timestamp with time zone, updated_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_existing_secret_id UUID;
  v_new_secret_id UUID;
  v_repo_url TEXT;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'El usuario es obligatorio';
  END IF;

  v_repo_url := COALESCE(NULLIF(TRIM(p_repository_url), ''), format('https://github.com/%s/%s', p_repository_owner, p_repository_name));

  SELECT sc.secret_id
    INTO v_existing_secret_id
  FROM public.serenity_connections sc
  WHERE sc.user_id = p_user_id
    AND sc.repository_owner = p_repository_owner
    AND sc.repository_name = p_repository_name
    AND sc.workflow_file_name = p_workflow_file_name
  LIMIT 1;

  IF v_existing_secret_id IS NULL THEN
    v_new_secret_id := public.serenity_create_secret(p_personal_access_token, p_user_id, p_repository_owner, p_repository_name);
  ELSE
    v_new_secret_id := public.serenity_replace_secret(v_existing_secret_id, p_personal_access_token, p_user_id, p_repository_owner, p_repository_name);
  END IF;

  INSERT INTO public.serenity_connections (
    user_id,
    github_username,
    repository_owner,
    repository_name,
    workflow_file_name,
    branch,
    repository_url,
    workflow_name,
    secret_id,
    token_hint,
    status,
    last_validated_at
  ) VALUES (
    p_user_id,
    COALESCE(NULLIF(TRIM(p_github_username), ''), p_repository_owner),
    p_repository_owner,
    p_repository_name,
    COALESCE(NULLIF(TRIM(p_workflow_file_name), ''), 'serenity-report.yml'),
    COALESCE(NULLIF(TRIM(p_branch), ''), 'main'),
    v_repo_url,
    COALESCE(NULLIF(TRIM(p_workflow_name), ''), 'Serenity Report'),
    v_new_secret_id,
    LEFT(p_personal_access_token, 4) || '...' || RIGHT(p_personal_access_token, 4),
    COALESCE(NULLIF(TRIM(p_status), ''), 'connected'),
    now()
  )
  ON CONFLICT ON CONSTRAINT serenity_connections_user_repo_unique
  DO UPDATE SET
    github_username = EXCLUDED.github_username,
    secret_id = EXCLUDED.secret_id,
    token_hint = EXCLUDED.token_hint,
    branch = EXCLUDED.branch,
    repository_url = EXCLUDED.repository_url,
    workflow_name = EXCLUDED.workflow_name,
    status = EXCLUDED.status,
    last_validated_at = EXCLUDED.last_validated_at,
    updated_at = now()
  RETURNING
    public.serenity_connections.id,
    public.serenity_connections.user_id,
    public.serenity_connections.github_username,
    public.serenity_connections.repository_owner,
    public.serenity_connections.repository_name,
    public.serenity_connections.workflow_file_name,
    public.serenity_connections.branch,
    public.serenity_connections.repository_url,
    public.serenity_connections.workflow_name,
    public.serenity_connections.secret_id,
    public.serenity_connections.status,
    public.serenity_connections.token_hint,
    public.serenity_connections.last_validated_at,
    public.serenity_connections.updated_at
  INTO
    id,
    user_id,
    github_username,
    repository_owner,
    repository_name,
    workflow_file_name,
    branch,
    repository_url,
    workflow_name,
    secret_id,
    status,
    token_hint,
    last_validated_at,
    updated_at;

  RETURN NEXT;
END;
$function$
;

