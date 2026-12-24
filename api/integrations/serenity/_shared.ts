/** Configuración de Serenity: la del usuario (Supabase) y la global de las variables de entorno. */
import { azureConnections } from '../../_adapters/supabase/azure-connections';
import { serenityConfigs } from '../../_adapters/supabase/serenity-configs';
import { resolveSerenityConfig, type SerenityRuntimeConfig } from '../../_usecases/serenity-config';

export type { SerenityConnectionSecret as AzureSerenitySecretRecord } from '../../_core/ports';
export type { SerenityRuntimeConfig as AzureSerenityRuntimeConfig } from '../../_usecases/serenity-config';
export { getAzureSerenityConnectionWithSecret } from '../../_adapters/supabase/serenity-configs';

/**
 * Lee la configuración de Azure DevOps + Serenity desde variables de entorno.
 * Se usa como fallback cuando no existe configuración por usuario en la base de datos.
 * Devuelve null si faltan las variables mínimas (organización, proyecto y release definition id).
 */
export function resolveAzureSerenityConfigFromEnv(): SerenityRuntimeConfig | null {
  const azureOrganization = String(process.env['AZURE_SERENITY_ORGANIZATION'] || '').trim();
  const azureProject = String(process.env['AZURE_SERENITY_PROJECT'] || '').trim();
  const releaseDefinitionId = Number(process.env['AZURE_SERENITY_RELEASE_DEFINITION_ID'] || 0);
  const pipelineName = String(process.env['AZURE_SERENITY_PIPELINE_NAME'] || 'Serenity Report CD').trim() || 'Serenity Report CD';
  const branch = String(process.env['AZURE_SERENITY_BRANCH'] || 'trunk').trim() || 'trunk';
  const personalAccessToken = String(
    process.env['AZURE_SERENITY_PAT'] || process.env['AZURE_DEVOPS_PAT'] || ''
  ).trim();

  if (!azureOrganization || !azureProject || !releaseDefinitionId || releaseDefinitionId <= 0) {
    return null;
  }

  return {
    azureOrganization,
    azureProject,
    releaseDefinitionId,
    pipelineName,
    branch,
    personalAccessToken,
  };
}

/** Configuración del usuario de la sesión; sin la suya, o ante un error de la base, la global. */
export function resolveAzureSerenityRuntimeConfig(userId: string): Promise<SerenityRuntimeConfig | null> {
  return resolveSerenityConfig(
    { serenity: serenityConfigs, connections: azureConnections, fromEnv: resolveAzureSerenityConfigFromEnv },
    userId,
  );
}
