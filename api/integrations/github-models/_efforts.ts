/** Esfuerzo de razonamiento que el usuario eligió para cada modelo de Copilot. */
import type { AuthenticatedUser } from '../../_core/ports';
import { modelEfforts } from '../../_adapters/supabase/model-efforts';
import { saveModelEffort } from '../../_usecases/copilot-connection';

export { type ModelEfforts, outputLimit, readEfforts } from '../../_usecases/copilot-connection';

export function saveEffort(user: AuthenticatedUser, model: string, level: string): Promise<void> {
  return saveModelEffort({ efforts: modelEfforts }, user, model, level);
}
