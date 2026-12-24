/** Configuración de Serenity por usuario guardada en Supabase (el token queda en su bóveda). */
import { ApiError, getSupabaseClients } from '../../_session';
import type { SerenityConfigGateway, SerenityConnectionSecret } from '../../_core/ports';

export async function getAzureSerenityConnectionWithSecret(userId: string): Promise<SerenityConnectionSecret | null> {
  const { adminClient } = getSupabaseClients();

  const { data, error } = await adminClient.rpc('azure_serenity_get_connection_secret', {
    p_user_id: userId,
  });

  if (error) {
    throw new ApiError(500, 'Error al consultar la configuración de Serenity Azure.');
  }

  const row = Array.isArray(data) ? data[0] : data;
  return row || null;
}

export const serenityConfigs: SerenityConfigGateway = {
  findWithSecret: getAzureSerenityConnectionWithSecret,
};
