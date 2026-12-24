/** Archivos en Supabase Storage con la llave de servicio (no dependen de las reglas RLS del navegador). */
import { getSupabaseClients } from '../../_session';
import type { FileStorageGateway } from '../../_core/ports';

export const fileStorage: FileStorageGateway = {
  async upload(bucket, path, content, contentType) {
    const { adminClient } = getSupabaseClients();
    const { error } = await adminClient.storage.from(bucket).upload(path, content, { contentType, upsert: true });
    if (error) throw error;
  },

  async sign(bucket, path, expiresInSeconds) {
    const { adminClient } = getSupabaseClients();
    const { data, error } = await adminClient.storage.from(bucket).createSignedUrl(path, expiresInSeconds);
    if (error || !data?.signedUrl) {
      console.warn('[storage] No se pudo firmar el archivo:', error?.message);
      return null;
    }
    return data.signedUrl;
  },

  async remove(bucket, paths) {
    const { adminClient } = getSupabaseClients();
    await adminClient.storage.from(bucket).remove(paths);
  },
};
