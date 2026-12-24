/** Punto de entrada de los módulos de GitHub Models. */
export {
  type AuthenticatedUser,
  ApiError,
  getSupabaseClients,
  getAuthTokenFromRequest,
  getAuthenticatedUser,
  toErrorResponse,
} from '../../_session';
export {
  type GithubConnectionRecord,
  type GithubSecretRecord,
  maskTokenHint,
  getGithubConnection,
  getGithubConnectionWithSecret,
  upsertGithubConnection,
  updateGithubConnectionStatus,
  disconnectGithubConnection,
  toConnectionView,
} from './_connections';
export { type DeviceStartResult, deviceStart, type DevicePollResult, devicePoll, validateGithubToken } from './_oauth';
export {
  assertCopilotAccess,
  type GithubModelInfo,
  type GithubModelsListing,
  listGithubModels,
  pinAutoChoice,
  exchangeCopilotToken,
  type GithubChatMessage,
  type GithubChatRequest,
  githubModelsChatCompletion,
  githubModelsChatCompletionStream,
  buildModelChain,
  isModelUnavailableError,
} from './_copilot';
