import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SessionService } from '@core/auth/session.service';
import { OwnApiFetch } from '@core/http/own-api-fetch';
import { provideFakePorts } from '../../../testing/fake-ports';
import { AiQuotaError } from './ai-quota';
import { CodeExplorerAgentService, isForcedToolUnsupported } from './code-explorer-agent.service';

describe('isForcedToolUnsupported', () => {
  it('reconoce el rechazo de tool_choice forzado de GitHub Models', () => {
    const error = {
      status: 502,
      error: {
        message:
          'GitHub Models devolvió un error: tool_choice: type "tool" and "any" are not supported for this model.',
      },
    };
    expect(isForcedToolUnsupported(error)).toBeTrue();
  });

  it('no confunde otros errores del proveedor', () => {
    expect(isForcedToolUnsupported({ status: 502, error: { message: 'HTTP 502' } })).toBeFalse();
    expect(isForcedToolUnsupported({ status: 0, message: 'Failed to fetch' })).toBeFalse();
    expect(isForcedToolUnsupported({ error: { message: 'tool_choice inválido para tools vacías' } })).toBeFalse();
  });
});

describe('CodeExplorerAgentService: límite de uso y herramienta forzada', () => {
  const MEMORY = 'ai-forced-tool-unsupported';
  const TOOLS = [{ type: 'function', function: { name: 'answer' } }];
  const FORCED_REJECTED = 'GitHub Models devolvió un error: tool_choice: type "tool" is not supported for this model.';
  const QUOTA = 'Se alcanzó el límite de uso de GitHub Models. Intenta más tarde.';
  let http: HttpTestingController;
  let request: jasmine.Spy;
  let service: CodeExplorerAgentService;

  const bodies = () => request.calls.allArgs().map(([, init]) => JSON.parse(init.body));
  const failure = (status: number, message: string) => new Response(JSON.stringify({ message }), { status });
  const streamed = (text: string) =>
    new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`);
  const stream = () =>
    service.streamAgentLlm('github-models', [{ role: 'user', content: 'hola' }], TOOLS, 'answer', {}, () => {});
  const settle = () => new Promise((resolve) => setTimeout(resolve));

  function create(): void {
    TestBed.resetTestingModule();
    request = jasmine.createSpy('request');
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        ...provideFakePorts(),
        { provide: OwnApiFetch, useValue: { request } },
        { provide: SessionService, useValue: { authHeaders: async () => undefined } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    service = TestBed.inject(CodeExplorerAgentService);
  }

  beforeEach(() => {
    localStorage.removeItem(MEMORY);
    create();
  });
  afterEach(() => localStorage.removeItem(MEMORY));

  it('con el cupo agotado hace una sola petición y sugiere cambiar de proveedor', async () => {
    const result = service.callAgentLlm('github-models', [{ role: 'user', content: 'hola' }], TOOLS).catch((e) => e);
    await settle();
    http
      .expectOne((r) => r.url.includes('github-models/chat'))
      .flush({ message: QUOTA }, { status: 429, statusText: 'Too Many Requests' });
    const error = await result;
    expect(error).toBeInstanceOf(AiQuotaError);
    expect(error.message).toBe(`${QUOTA} También puedes elegir otro proveedor en Configuración.`);
    http.verify();
  });

  it('el streaming también avisa del cupo agotado', async () => {
    request.and.resolveTo(failure(429, QUOTA));
    await expectAsync(stream()).toBeRejectedWithError(AiQuotaError, new RegExp(QUOTA));
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('si el modelo no acepta la herramienta forzada, repite en automático y lo recuerda en la próxima visita', async () => {
    request.and.returnValues(Promise.resolve(failure(502, FORCED_REJECTED)), Promise.resolve(streamed('listo')));
    expect((await stream()).message.content).toBe('listo');
    expect(bodies().map((b) => typeof b.tool_choice)).toEqual(['object', 'string']);
    expect(bodies()[1].messages.at(-1).content).toContain('`answer`');

    create();
    request.and.resolveTo(streamed('listo'));
    await stream();
    expect(bodies().map((b) => b.tool_choice)).toEqual(['auto']);
  });

  it('«Profundo» pide razonamiento a Copilot, en streaming y en la llamada normal', async () => {
    const question = [{ role: 'user' as const, content: 'hola' }];
    request.and.callFake(async () => streamed('listo'));
    for (const thinking of [true, false]) {
      await service.streamAgentLlm('github-models', question, TOOLS, undefined, { thinking }, () => {});
    }
    expect(bodies().map((b) => b.reasoning_effort)).toEqual(['high', undefined]);

    const normal = service.callAgentLlm('github-models', question, TOOLS, undefined, { thinking: true });
    await settle();
    const call = http.expectOne((r) => r.url.includes('github-models/chat'));
    expect(call.request.body.reasoning_effort).toBe('high');
    call.flush({
      choices: [{ message: { role: 'assistant', content: 'listo' } }],
      usage: { reasoning_effort: 'high' },
    });
    expect((await normal).usage?.reasoning_effort).toBe('high');
  });

  it('con «Automático» toda la pregunta sigue con el modelo que eligió Copilot', async () => {
    const question = [{ role: 'user' as const, content: 'hola' }];
    const chosen = { choices: [{ delta: { content: 'ok' } }], usage: { auto_model: 'liviano' } };
    request.and.callFake(async () => new Response(`data: ${JSON.stringify(chosen)}\n\ndata: [DONE]\n\n`));
    const auto = {};
    for (let step = 0; step < 2; step++) {
      await service.streamAgentLlm('github-models', question, TOOLS, undefined, { auto }, () => {});
    }
    expect(bodies().map((b) => b.auto_model)).toEqual([undefined, 'liviano']);

    const normal = service.callAgentLlm('github-models', question, TOOLS, undefined, { auto });
    await settle();
    const call = http.expectOne((r) => r.url.includes('github-models/chat'));
    expect(call.request.body.auto_model).toBe('liviano');
    call.flush({ choices: [{ message: { role: 'assistant', content: 'ok' } }], usage: { auto_model: 'otro' } });
    await normal;
    expect(auto).toEqual({ model: 'otro' });
  });

  it('lo olvida a los 7 días e ignora datos dañados', async () => {
    const eightDays = Date.now() - 8 * 24 * 60 * 60 * 1000;
    for (const saved of [JSON.stringify({ 'github-models': eightDays }), 'no es json', 'null']) {
      localStorage.setItem(MEMORY, saved);
      create();
      request.and.resolveTo(streamed('listo'));
      await stream();
      expect(typeof bodies()[0].tool_choice)
        .withContext(saved)
        .toBe('object');
    }
  });
});
