/** Punto de entrada de los módulos de GitHub Models. */
export { toErrorResponse } from '../../_endpoint';
export { ApiError, getAuthTokenFromRequest, getAuthenticatedUser } from '../../_session';
export { toConnectionView } from '../../_usecases/copilot-connection';
export { deviceStart, devicePoll, validateGithubToken } from './_oauth';
export {
  assertCopilotAccess,
  type GithubModelsListing,
  listGithubModels,
  pinAutoChoice,
  exchangeCopilotToken,
  githubModelsChatCompletion,
  githubModelsChatCompletionStream,
  buildModelChain,
  isModelUnavailableError,
} from './_copilot';
