import { azureConnections } from '../../../_adapters/supabase/azure-connections';
import { endpoint } from '../../../_endpoint';
import { validateConnection } from '../../../_usecases/azure-connection';
import { getAuthenticatedUser, normalizeOrganization, validateAzureConnection } from '../_shared';

const deps = {
  connections: azureConnections,
  checkToken: validateAzureConnection,
  normalizeOrganization,
};

export default endpoint({
  POST: async (req) => {
    const user = await getAuthenticatedUser(req.headers);
    const { organization } = req.body || {};
    return validateConnection(deps, user.id, organization ? String(organization) : '');
  },
});
