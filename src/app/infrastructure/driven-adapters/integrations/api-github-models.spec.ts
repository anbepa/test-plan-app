import { http } from '../../../../../api/_http';
import {
  ApiError,
  assertCopilotAccess,
  type GithubModelsListing,
  buildModelChain,
  devicePoll,
  deviceStart,
  exchangeCopilotToken,
  getAuthTokenFromRequest,
  githubModelsChatCompletion,
  githubModelsChatCompletionStream,
  isModelUnavailableError,
  listGithubModels,
  maskTokenHint,
  toConnectionView,
  toErrorResponse,
  validateGithubToken,
} from '../../../../../api/integrations/github-models/_shared';
import { fakeFetch, quietConsole, useNodeGlobals, type FakeCall, type FakeReply } from './api-fakes.spec';

type Route = (url: string, init: FakeCall['init']) => FakeReply | Error;

const TOKEN_URL = 'https://api.github.com/copilot_internal/v2/token';
const CHAT_URL = 'https://api.githubcopilot.com/chat/completions';
const MODELS_URL = 'https://api.githubcopilot.com/models';

describe('api/integrations/github-models/_shared', () => {
  const env = useNodeGlobals();
  quietConsole();
  const originalFetch = http.fetch;
  afterEach(() => (http.fetch = originalFetch));

  function network(route: Route) {
    const fake = fakeFetch(route);
    http.fetch = fake.fetch as unknown as typeof http.fetch;
    return fake.calls;
  }

  /** Copilot entrega un token de sesión y responde el resto con `route`. */
  const withCopilotToken =
    (route: Route): Route =>
    (url, init) =>
      url === TOKEN_URL ? { body: { token: 'sesion-falsa' } } : route(url, init);

  describe('sesión y respuestas', () => {
    it('lee el Bearer de la cabecera Authorization', () => {
      expect(getAuthTokenFromRequest({ authorization: 'Bearer abc123 ' })).toBe('abc123');
      expect(getAuthTokenFromRequest({ authorization: ['bearer xyz'] })).toBe('xyz');
      expect(() => getAuthTokenFromRequest({})).toThrow(
        jasmine.objectContaining({ status: 401, message: 'No autorizado. Inicia sesión nuevamente.' }),
      );
      expect(() => getAuthTokenFromRequest({ authorization: 'Basic abc' })).toThrow(
        jasmine.objectContaining({ status: 401, message: 'Token de autorización inválido.' }),
      );
    });

    it('enmascara el token y arma la vista de la conexión', () => {
      expect(maskTokenHint('gho_abcd12ef')).toBe('••••12EF');
      expect(maskTokenHint('')).toBe('••••----');
      expect(toConnectionView(null)).toBeNull();
      const row = {
        id: 'c1',
        user_id: 'u1',
        enabled: true,
        selected_model: null,
        status: 'connected' as const,
        token_hint: '',
        last_validated_at: null,
        updated_at: '2026-01-01',
      };
      expect(toConnectionView(row, '••••0000')).toEqual({
        id: 'c1',
        status: 'connected',
        enabled: true,
        selectedModel: null,
        tokenHint: '••••0000',
        lastValidatedAt: null,
        updatedAt: '2026-01-01',
      });
    });

    it('toErrorResponse: incluye el detalle técnico solo fuera de producción', () => {
      const error = new ApiError(502, 'Falló', { causa: 'x' });
      expect(toErrorResponse(error)).toEqual({ status: 502, body: { message: 'Falló', debug: { causa: 'x' } } });
      env()['NODE_ENV'] = 'production';
      expect(toErrorResponse(error)).toEqual({ status: 502, body: { message: 'Falló' } });
      expect(toErrorResponse(new Error('oculto'))).toEqual({
        status: 500,
        body: { message: 'Error interno del servidor.' },
      });
    });
  });

  describe('Device Flow de GitHub', () => {
    it('deviceStart pide el código con el client_id de la app propia y el alcance por defecto', async () => {
      const calls = network(() => ({
        body: { device_code: 'dc', user_code: 'ABCD-1234', expires_in: 900 },
      }));
      expect(await deviceStart()).toEqual({
        deviceCode: 'dc',
        userCode: 'ABCD-1234',
        verificationUri: 'https://github.com/login/device',
        expiresIn: 900,
        interval: 5,
      });
      expect(calls[0].url).toBe('https://github.com/login/device/code');
      expect(calls[0].init.method).toBe('POST');
      expect(calls[0].init.body).toBe('client_id=Ov23liN7wcSKasPqR2ds&scope=read%3Auser');
      expect(calls[0].init.headers).toEqual(
        jasmine.objectContaining({ Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }),
      );
    });

    it('deviceStart sin device_code es un 502 con el detalle de GitHub', async () => {
      network(() => ({ status: 400, body: { error: 'unauthorized_client', error_description: 'App no válida' } }));
      await expectAsync(deviceStart()).toBeRejectedWith(
        jasmine.objectContaining({ status: 502, message: 'GitHub no devolvió un device_code válido: App no válida' }),
      );
    });

    it('assertCopilotAccess solo acepta un catálogo real; si no, explica por qué', async () => {
      const models = [{ id: 'm', displayName: 'M', publisher: 'P' }];
      await expectAsync(assertCopilotAccess(async () => ({ models, source: 'copilot' }))).toBeResolved();
      const rejected = async (list: () => Promise<GithubModelsListing>, reason: RegExp) =>
        expectAsync(assertCopilotAccess(list)).toBeRejectedWith(
          jasmine.objectContaining({ status: 403, message: jasmine.stringMatching(reason) }),
        );
      await rejected(async () => ({ models, source: 'fallback', error: 'HTTP 401' }), /No se cambió.*HTTP 401/);
      await rejected(async () => ({ models: [], source: 'copilot' }), /Copilot no aceptó/);
      await rejected(() => Promise.reject(new Error('sin licencia')), /sin licencia/);
    });

    it('devicePoll traduce cada estado de GitHub', async () => {
      const poll = async (body: unknown) => {
        network(() => ({ body }));
        return devicePoll('dc');
      };
      expect(await poll({ error: 'authorization_pending' })).toEqual({ pending: true, slowDown: false });
      expect(await poll({ error: 'slow_down' })).toEqual({ pending: true, slowDown: true });
      expect(await poll({ access_token: 'gho_x', token_type: 'bearer', scope: 'read:user' })).toEqual({
        pending: false,
        accessToken: 'gho_x',
        tokenType: 'bearer',
        scope: 'read:user',
      });
      await expectAsync(poll({ error: 'expired_token' })).toBeRejectedWith(jasmine.objectContaining({ status: 410 }));
      await expectAsync(poll({ error: 'access_denied' })).toBeRejectedWith(jasmine.objectContaining({ status: 403 }));
      await expectAsync(poll({})).toBeRejectedWith(
        jasmine.objectContaining({ status: 502, message: 'GitHub no devolvió un access_token.' }),
      );
    });

    it('fallo de red y tiempo de espera', async () => {
      network(() => new Error('getaddrinfo ENOTFOUND'));
      await expectAsync(deviceStart()).toBeRejectedWith(
        jasmine.objectContaining({ status: 502, message: 'Error de conexión con GitHub.' }),
      );
      network(() => new Error('The user aborted a request.'));
      await expectAsync(deviceStart()).toBeRejectedWith(jasmine.objectContaining({ status: 504 }));
    });
  });

  describe('token y modelos', () => {
    it('validateGithubToken: 401 es token inválido; otro error, 502', async () => {
      const calls = network(() => ({ body: { login: 'yo' } }));
      await validateGithubToken('gho_x');
      expect(calls[0].url).toBe('https://api.github.com/user');
      expect(calls[0].init.headers!['Authorization']).toBe('Bearer gho_x');

      network(() => ({ status: 401, body: {} }));
      await expectAsync(validateGithubToken('gho_x')).toBeRejectedWith(
        jasmine.objectContaining({ status: 401, message: 'Token de GitHub inválido o expirado.' }),
      );
      network(() => ({ status: 500, body: {} }));
      await expectAsync(validateGithubToken('gho_x')).toBeRejectedWith(jasmine.objectContaining({ status: 502 }));
    });

    it('exchangeCopilotToken: 401/403 es cuenta sin Copilot; sin token, 502', async () => {
      const calls = network(() => ({ body: { token: 'sesion' } }));
      expect(await exchangeCopilotToken('gho_x')).toBe('sesion');
      expect(calls[0].url).toBe(TOKEN_URL);
      expect(calls[0].init.headers!['Authorization']).toBe('token gho_x');

      for (const status of [401, 403]) {
        network(() => ({ status, body: {} }));
        await expectAsync(exchangeCopilotToken('gho_x')).toBeRejectedWith(
          jasmine.objectContaining({ status: 401, message: jasmine.stringContaining('suscripcion de Copilot') }),
        );
      }
      network(() => ({ body: {} }));
      await expectAsync(exchangeCopilotToken('gho_x')).toBeRejectedWith(
        jasmine.objectContaining({
          status: 502,
          message: 'No se pudo obtener el token de sesion de Copilot: HTTP 200',
        }),
      );
    });

    it('listGithubModels: catálogo de Copilot solo con modelos de chat habilitados, sin repetidos', async () => {
      const calls = network(
        withCopilotToken(() => ({
          body: {
            data: [
              {
                id: 'gpt-4.1',
                name: 'GPT-4.1',
                vendor: 'OpenAI',
                billing: { multiplier: 0 },
                capabilities: {
                  type: 'chat',
                  family: 'gpt-4.1',
                  supports: { streaming: true, tool_calls: true },
                  limits: { max_output_tokens: 16384 },
                },
                model_picker_category: 'versatile',
              },
              { id: 'gpt-4.1', name: 'Repetido' },
              { id: 'emb', capabilities: { type: 'embeddings' } },
              { id: 'oculto', model_picker_enabled: false },
            ],
          },
        })),
      );
      const listing = await listGithubModels('gho_x');
      expect(calls[1].url).toBe(MODELS_URL);
      expect(calls[1].init.headers).toEqual(
        jasmine.objectContaining({ Authorization: 'Bearer sesion-falsa', 'Copilot-Integration-Id': 'vscode-chat' }),
      );
      expect(listing).toEqual({
        source: 'copilot',
        models: [
          {
            id: 'gpt-4.1',
            displayName: 'GPT-4.1',
            publisher: 'OpenAI',
            family: 'gpt-4.1',
            category: 'versatile',
            multiplier: 0,
            preview: undefined,
            streaming: true,
            tools: true,
            maxOutputTokens: 16384,
          },
        ],
      });
    });

    it('listGithubModels: si Copilot falla, lista de respaldo con el motivo', async () => {
      network(() => ({ status: 401, body: {} }));
      const listing = await listGithubModels('gho_x');
      expect(listing.source).toBe('fallback');
      expect(listing.error).toContain('suscripcion de Copilot');
      expect(listing.models.map((model) => model.id)).toContain('gpt-4o');
    });

    it('listGithubModels: respeta un catálogo propio configurado', async () => {
      env()['GITHUB_MODELS_CATALOG_URL'] = 'https://catalogo.example.test/modelos';
      const calls = network(() => ({ body: { models: [{ name: 'm1', display_name: 'Modelo 1' }] } }));
      expect(await listGithubModels('gho_x')).toEqual({
        source: 'catalog',
        models: [{ id: 'm1', displayName: 'Modelo 1', publisher: 'GitHub' }],
      });
      expect(calls[0].url).toBe('https://catalogo.example.test/modelos');
    });
  });

  describe('inferencia', () => {
    const request = { model: 'gpt-4.1', messages: [{ role: 'user' as const, content: 'hola' }] };

    it('chat: token de sesión, valores por defecto y herramientas solo si hay', async () => {
      const calls = network(withCopilotToken(() => ({ body: { choices: [] } })));
      expect(await githubModelsChatCompletion('gho_x', { ...request, tools: [] })).toEqual({ choices: [] });
      expect(calls[1].url).toBe(CHAT_URL);
      expect(calls[1].init.headers!['Authorization']).toBe('Bearer sesion-falsa');
      expect(JSON.parse(calls[1].init.body!)).toEqual({ ...request, temperature: 0.5, max_tokens: 4000 });
    });

    it('chat: traduce 401, 404, 429 y otros errores', async () => {
      const cases: [number, number, string][] = [
        [401, 401, 'Token de GitHub inválido o expirado para inferencia.'],
        [404, 404, 'El modelo o el endpoint de GitHub Models no está disponible para tu cuenta.'],
        [429, 429, 'Se alcanzó el límite de uso de GitHub Models. Intenta más tarde.'],
        [400, 502, 'GitHub Models devolvió un error: modelo raro'],
      ];
      for (const [status, expected, message] of cases) {
        network(withCopilotToken(() => ({ status, body: { error: { message: 'modelo raro' } } })));
        await expectAsync(githubModelsChatCompletion('gho_x', request)).toBeRejectedWith(
          jasmine.objectContaining({ status: expected, message }),
        );
      }
    });

    it('chat y stream: si el modelo no acepta la herramienta forzada, repite en automático y lo recuerda', async () => {
      const forced = {
        ...request,
        model: 'modelo-que-razona',
        tools: [{ type: 'function', function: { name: 'guardar' } }],
        tool_choice: { type: 'function', function: { name: 'guardar' } },
      };
      const calls = network(
        withCopilotToken((_url, init) =>
          typeof JSON.parse(init.body!).tool_choice === 'object'
            ? {
                status: 400,
                body: { error: { message: 'tool_choice: type "tool" and "any" are not supported for this model.' } },
              }
            : { body: { choices: [] } },
        ),
      );
      const bodies = () => calls.filter((c) => c.url === CHAT_URL).map((c) => JSON.parse(c.init.body!));

      expect(await githubModelsChatCompletion('gho_x', forced)).toEqual({ choices: [] });
      expect(bodies().map((b) => b.tool_choice)).toEqual([forced.tool_choice, 'auto']);
      expect(bodies()[1].messages.at(-1)).toEqual({
        role: 'user',
        content: 'Responde ahora llamando a la herramienta `guardar`.',
      });

      // La siguiente ya sale en automático: no se pierde otra petición.
      expect((await githubModelsChatCompletionStream('gho_x', forced)).status).toBe(200);
      expect(bodies().length).toBe(3);
      expect(bodies()[2]).toEqual(jasmine.objectContaining({ stream: true, tool_choice: 'auto' }));
    });

    it('stream: pide SSE y devuelve la respuesta para reenviarla; los errores se traducen igual', async () => {
      const calls = network(withCopilotToken(() => ({ body: 'data: {}\n\n' })));
      const response = await githubModelsChatCompletionStream('gho_x', {
        ...request,
        stream_options: { include_usage: true },
      });
      expect(response.status).toBe(200);
      expect(calls[1].init.headers!['Accept']).toBe('text/event-stream');
      expect(JSON.parse(calls[1].init.body!)).toEqual(
        jasmine.objectContaining({ stream: true, stream_options: { include_usage: true } }),
      );

      network(withCopilotToken(() => ({ status: 429, body: {} })));
      await expectAsync(githubModelsChatCompletionStream('gho_x', request)).toBeRejectedWith(
        jasmine.objectContaining({ status: 429 }),
      );
    });

    it('cadena de modelos y modelos no disponibles', () => {
      expect(buildModelChain(' gpt-4.1 ', 'GPT-4.1')).toEqual(['gpt-4.1']);
      expect(buildModelChain('', 'o3')).toEqual(['o3']);
      expect(buildModelChain(null, null)).toEqual(['gpt-4o']);
      expect(isModelUnavailableError(404, '')).toBeTrue();
      expect(isModelUnavailableError(400, 'The requested model is not supported.')).toBeTrue();
      expect(isModelUnavailableError(400, 'bad request')).toBeFalse();
      expect(isModelUnavailableError(429, 'model busy')).toBeFalse();
    });
  });
});
