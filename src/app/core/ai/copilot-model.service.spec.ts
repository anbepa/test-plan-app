import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { SessionService } from '@core/auth/session.service';
import type { GitHubModel, GitHubModelsConnectionResponse } from '@domain/models/github-models.model';
import { GitHubModelsIntegrationService } from '@infrastructure/driven-adapters/integrations/github-models-integration.service';
import { AiProvidersService } from './ai-providers.service';
import { CopilotModelService } from './copilot-model.service';

const MODELS: GitHubModel[] = [
  { id: 'auto', displayName: 'Automático' },
  {
    id: 'rapido',
    displayName: 'Rápido',
    category: 'lightweight',
    efforts: ['low', 'medium', 'max'],
    defaultEffort: 'medium',
  },
  { id: 'capaz', displayName: 'Capaz', category: 'powerful', efforts: ['medium', 'high'], defaultEffort: 'medium' },
  { id: 'nuevo', displayName: 'Nuevo', category: 'experimental' },
];

describe('CopilotModelService', () => {
  let api: jasmine.SpyObj<GitHubModelsIntegrationService>;
  let provider: BehaviorSubject<string>;
  let userId: string;
  let copilot: CopilotModelService;

  const listing = (
    selectedModel: string | null,
    efforts: Record<string, string> = {},
    source: 'copilot' | 'fallback' = 'copilot',
  ) => api.listModels.and.returnValue(of({ models: MODELS, selectedModel, efforts, source }));

  beforeEach(() => {
    api = jasmine.createSpyObj<GitHubModelsIntegrationService>('GitHubModelsIntegrationService', [
      'listModels',
      'updatePreferences',
    ]);
    api.updatePreferences.and.returnValue(of({} as GitHubModelsConnectionResponse));
    provider = new BehaviorSubject('github-models');
    userId = 'u1';
    TestBed.configureTestingModule({
      providers: [
        { provide: GitHubModelsIntegrationService, useValue: api },
        { provide: AiProvidersService, useValue: { activeProviderId$: provider } },
        { provide: SessionService, useValue: { sessionUserId: async () => userId } },
      ],
    });
    copilot = TestBed.inject(CopilotModelService);
  });

  it('solo hay qué elegir cuando responde Copilot', () => {
    expect(copilot.active()).toBeTrue();
    provider.next('deepseek');
    expect(copilot.active()).toBeFalse();
  });

  it('agrupa los modelos por gasto y deja «Automático» aparte', async () => {
    listing('rapido');
    await copilot.load();
    expect(copilot.automatic()?.id).toBe('auto');
    expect(copilot.groups().map((group) => [group.label, group.models.map((model) => model.id)])).toEqual([
      ['Rápidos · gastan menos', ['rapido']],
      ['Más capaces · gastan más', ['capaz']],
      ['Otros', ['nuevo']],
    ]);
  });

  it('ofrece los niveles del modelo y cada uno recuerda el suyo; descarta el que ya no admite', async () => {
    listing('rapido', { rapido: 'max', capaz: 'low' });
    await copilot.load();
    expect(copilot.effortOptions().map((option) => option.label)).toEqual(['Bajo', 'Medio (predeterminado)', 'Máximo']);
    expect(copilot.effort()).toBe('max');
    await copilot.chooseModel('capaz');
    expect(copilot.effort()).toBe('medium');
    await copilot.chooseModel('auto');
    expect([copilot.isAutomatic(), copilot.effortOptions().length, copilot.effort()]).toEqual([true, 0, '']);
  });

  it('guarda el modelo y el esfuerzo sin tocar el interruptor de la conexión', async () => {
    listing('rapido');
    await copilot.load();
    expect(api.updatePreferences).not.toHaveBeenCalled();
    await copilot.chooseModel('capaz');
    await copilot.chooseEffort('high');
    expect(api.updatePreferences.calls.allArgs()).toEqual([
      [{ selectedModel: 'capaz' }],
      [{ selectedModel: 'capaz', effort: 'high' }],
    ]);
    expect(copilot.effort()).toBe('high');
  });

  it('si no se pudo guardar vuelve a lo anterior y lo dice', async () => {
    listing('rapido');
    await copilot.load();
    api.updatePreferences.and.returnValue(throwError(() => ({ status: 500, error: { message: 'Sin servicio.' } })));
    await copilot.chooseModel('capaz');
    expect([copilot.selectedId(), copilot.error(), copilot.saving()]).toEqual(['rapido', 'Sin servicio.', false]);
    api.updatePreferences.and.returnValue(throwError(() => new Error('0 Unknown Error')));
    await copilot.chooseEffort('max');
    expect([copilot.effort(), copilot.error()]).toEqual(['medium', 'No se pudo guardar el cambio de modelo.']);
  });

  it('una cuenta recién conectada queda con un modelo; una lista sin verificar no decide', async () => {
    listing(null, {}, 'fallback');
    await copilot.load();
    expect([copilot.selectedId(), api.updatePreferences.calls.count()]).toEqual(['', 0]);
    listing(null);
    await copilot.load();
    expect(copilot.selectedId()).toBe('auto');
    expect(api.updatePreferences).toHaveBeenCalledOnceWith({ selectedModel: 'auto' });
  });

  it('no cambia solo un modelo que la cuenta ya no trae', async () => {
    listing('retirado');
    await copilot.load();
    expect([copilot.selectedId(), copilot.selected()]).toEqual(['retirado', undefined]);
    expect(api.updatePreferences).not.toHaveBeenCalled();
  });

  it('con otro usuario olvida lo del anterior aunque la lista falle', async () => {
    listing('rapido');
    await copilot.load();
    userId = 'u2';
    api.listModels.and.returnValue(throwError(() => new Error('sin red')));
    await copilot.load();
    expect([copilot.loaded(), copilot.selectedId()]).toEqual([false, '']);
    expect(copilot.error()).toBe('No se pudieron cargar los modelos de Copilot.');
  });

  it('dos chats que abren a la vez hacen una sola consulta', async () => {
    listing('rapido');
    await Promise.all([copilot.load(), copilot.load()]);
    expect(api.listModels).toHaveBeenCalledTimes(1);
  });
});
