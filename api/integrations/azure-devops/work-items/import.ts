import { azureConnections } from '../../../_adapters/supabase/azure-connections';
import { endpoint } from '../../../_endpoint';
import { importUserStory } from '../../../_usecases/azure-work-item';
import { getAuthenticatedUser, importAzureUserStory } from '../_shared';

const deps = { connections: azureConnections, importStory: importAzureUserStory };

export default endpoint({
  POST: async (req) => {
    const user = await getAuthenticatedUser(req.headers);
    return importUserStory(deps, user.id, req.body?.userStoryId);
  },
});
