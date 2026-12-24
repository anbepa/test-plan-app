/** Conexión de GitHub Models guardada en la base de datos (ver `_adapters/supabase/copilot-connections.ts`). */
export type {
  CopilotConnection as GithubConnectionRecord,
  CopilotConnectionSecret as GithubSecretRecord,
} from '../../_core/ports';
export {
  disconnectGithubConnection,
  getGithubConnection,
  getGithubConnectionWithSecret,
  updateGithubConnectionStatus,
  upsertGithubConnection,
} from '../../_adapters/supabase/copilot-connections';
export { toConnectionView } from '../../_usecases/copilot-connection';

export function maskTokenHint(token: string): string {
  const lastFour = (token || '').slice(-4).toUpperCase();
  return `••••${lastFour || '----'}`;
}
