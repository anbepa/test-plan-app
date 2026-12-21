/** Acciones aceptadas por los proxies de IA (`/api/gemini-proxy`, `/api/deepseek-proxy`). */
export type AiProxyAction = 'generateScope' | 'generateTextCases' | 'enhanceStaticSection' | 'refineDetailedTestCases';

/** Cuerpo común que se envía a los proxies de IA. */
export interface ProxyRequestBody<TPayload = unknown> {
  action: AiProxyAction;
  payload: TPayload;
}
