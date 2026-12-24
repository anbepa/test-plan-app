/** Configuración del release de Serenity para el usuario: la suya o, si no tiene, la de las variables de entorno. */
import { ApiError } from '../_core/errors';
import type { AzureConnectionGateway, SerenityConfigGateway } from '../_core/ports';

export interface SerenityRuntimeConfig {
  azureOrganization: string;
  azureProject: string;
  releaseDefinitionId: number;
  pipelineName: string;
  branch: string;
  personalAccessToken: string;
}

export interface SerenityConfigDeps {
  serenity: SerenityConfigGateway;
  connections: AzureConnectionGateway;
  /** Configuración global (variables de entorno), o null si falta lo mínimo. */
  fromEnv(): SerenityRuntimeConfig | null;
}

/** El PAT prefiere la conexión principal de Azure DevOps del usuario. Ante un error de la base usa la global. */
export async function resolveSerenityConfig(
  deps: SerenityConfigDeps,
  userId: string,
): Promise<SerenityRuntimeConfig | null> {
  try {
    const userAzurePat = async (): Promise<string> => {
      try {
        return (await deps.connections.findWithSecret(userId, null))?.personal_access_token || '';
      } catch {
        return '';
      }
    };

    const serenityConnection = await deps.serenity.findWithSecret(userId);

    // Sin configuración propia: organización, proyecto y release de las variables de entorno,
    // con el PAT de la conexión principal del usuario.
    if (!serenityConnection) {
      const envConfig = deps.fromEnv();
      if (!envConfig) return null;
      const userPat = await userAzurePat();
      return { ...envConfig, personalAccessToken: userPat || envConfig.personalAccessToken };
    }

    let pat = serenityConnection.personal_access_token;
    const userPat = await userAzurePat();
    if (userPat) pat = userPat;

    // Si el PAT sigue vacío, usa el de las variables de entorno.
    if (!pat) {
      const envConfig = deps.fromEnv();
      if (envConfig?.personalAccessToken) pat = envConfig.personalAccessToken;
    }

    return {
      azureOrganization: serenityConnection.azure_organization,
      azureProject: serenityConnection.azure_project,
      releaseDefinitionId: serenityConnection.release_definition_id,
      pipelineName: serenityConnection.pipeline_name,
      branch: serenityConnection.branch,
      personalAccessToken: pat,
    };
  } catch (error) {
    if (!(error instanceof ApiError)) {
      console.warn('[serenity-azure] No se pudo cargar la configuración Azure por usuario.', error);
    }
  }

  return deps.fromEnv();
}
