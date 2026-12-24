/** Esfuerzo de razonamiento que el usuario eligió para cada modelo de Copilot. */
import { ApiError, type AuthenticatedUser, getSupabaseClients } from '../../_session';

/** Va en los datos del usuario de Supabase Auth: llega con su sesión, sin otra consulta ni otra tabla. */
const EFFORTS_KEY = 'copilot_efforts';

/** Niveles que conoce el SDK. Cada modelo admite solo algunos (`GithubModelInfo.efforts`). */
const EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** Id del modelo → nivel elegido. Sin nivel guardado, el modelo usa su predeterminado. */
export type ModelEfforts = Record<string, string>;

export function readEfforts(user: AuthenticatedUser): ModelEfforts {
  const saved = user.metadata?.[EFFORTS_KEY];
  if (!saved || typeof saved !== 'object') return {};
  return Object.fromEntries(Object.entries(saved).filter(([, level]) => EFFORT_LEVELS.includes(level)));
}

export async function saveEffort(user: AuthenticatedUser, model: string, level: string): Promise<void> {
  if (!EFFORT_LEVELS.includes(level)) throw new ApiError(400, 'El nivel de esfuerzo no es válido.');
  const { adminClient } = getSupabaseClients();
  // Supabase une estos datos con los que ya tiene el usuario; no borra los demás.
  const { error } = await adminClient.auth.admin.updateUserById(user.id, {
    user_metadata: { [EFFORTS_KEY]: { ...readEfforts(user), [model]: level } },
  });
  if (error) throw new ApiError(500, 'No se pudo guardar el esfuerzo del modelo.');
}
