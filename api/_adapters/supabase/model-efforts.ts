/** Esfuerzo de razonamiento por modelo, en los datos del usuario de Supabase Auth (sin otra tabla). */
import { ApiError, getSupabaseClients } from '../../_session';
import { EFFORTS_KEY, type ModelEffortsGateway } from '../../_core/ports';

export const modelEfforts: ModelEffortsGateway = {
  async save(userId, efforts) {
    const { adminClient } = getSupabaseClients();
    // Supabase une estos datos con los que ya tiene el usuario; no borra los demás.
    const { error } = await adminClient.auth.admin.updateUserById(userId, {
      user_metadata: { [EFFORTS_KEY]: efforts },
    });
    if (error) throw new ApiError(500, 'No se pudo guardar el esfuerzo del modelo.');
  },
};
