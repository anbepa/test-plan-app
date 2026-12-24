import { azureConnections } from '../../_adapters/supabase/azure-connections';
import { endpoint, queryParam } from '../../_endpoint';
import { getConnection, removeConnection, saveConnection } from '../../_usecases/azure-connection';
import { getAuthenticatedUser, maskTokenHint, normalizeOrganization, validateAzureConnection } from './_shared';

const deps = {
  connections: azureConnections,
  checkToken: validateAzureConnection,
  normalizeOrganization,
  tokenHint: maskTokenHint,
};

export default endpoint({
  GET: async (req) => {
    const user = await getAuthenticatedUser(req.headers);
    return getConnection(deps, user.id, queryParam(req, 'organization'));
  },
  POST: async (req) => {
    const user = await getAuthenticatedUser(req.headers);
    const { organization, personalAccessToken } = req.body || {};
    return saveConnection(deps, user.id, {
      organization: String(organization || ''),
      token: String(personalAccessToken || ''),
    });
  },
  DELETE: async (req) => {
    const user = await getAuthenticatedUser(req.headers);
    return removeConnection(deps, user.id, queryParam(req, 'organization'));
  },
});
