import { modelEfforts } from '../../../../../api/_adapters/supabase/model-efforts';
import { outputLimit, readEfforts, saveModelEffort } from '../../../../../api/_usecases/copilot-connection';
import { useNodeGlobals } from './api-fakes.spec';

describe('Esfuerzo de cada modelo de Copilot', () => {
  const env = useNodeGlobals();
  const ID = '11111111-1111-4111-8111-111111111111';
  const user = (copilot_efforts?: unknown) => ({ id: ID, metadata: { username: 'qa', copilot_efforts } });

  const saveEffort = (who: ReturnType<typeof user>, model: string, level: string) =>
    saveModelEffort({ efforts: modelEfforts }, who, model, level);

  function supabase(status = 200) {
    Object.assign(env(), {
      SUPABASE_URL: 'https://db.local',
      SUPABASE_ANON_KEY: 'anon',
      SUPABASE_SERVICE_ROLE_KEY: 'servicio',
    });
    const body = JSON.stringify(status === 200 ? { id: ID } : { message: 'falló' });
    return spyOn(window, 'fetch').and.callFake(async () => new Response(body, { status }));
  }

  it('lee el nivel de cada modelo e ignora datos dañados', () => {
    expect(readEfforts(user({ a: 'high', b: 'inventado', c: 3 }))).toEqual({ a: 'high' });
    expect(readEfforts(user('texto'))).toEqual({});
    expect(readEfforts({ id: ID })).toEqual({});
  });

  it('el tope de escritura crece con el nivel para que razonar no corte la respuesta', () => {
    expect(outputLimit(8000, 'low')).toBe(8000);
    const levels = ['low', 'medium', 'high', 'xhigh', 'max'].map((level) => outputLimit(8000, level));
    expect(levels).toEqual([...levels].sort((a, b) => a - b));
    expect(outputLimit(8000)).toBe(outputLimit(8000, 'medium'));
  });

  it('guarda el nivel sin tocar los de otros modelos ni los demás datos del usuario', async () => {
    const fetch = supabase();
    await saveEffort(user({ a: 'high' }), 'b', 'low');
    const [url, init] = fetch.calls.mostRecent().args;
    expect(String(url)).toBe('https://db.local/auth/v1/admin/users/' + ID);
    expect(JSON.parse(String(init?.body))).toEqual({ user_metadata: { copilot_efforts: { a: 'high', b: 'low' } } });
  });

  it('rechaza un nivel desconocido y avisa si no se pudo guardar', async () => {
    const fetch = supabase(500);
    await expectAsync(saveEffort(user(), 'a', 'inventado')).toBeRejectedWith(jasmine.objectContaining({ status: 400 }));
    expect(fetch).not.toHaveBeenCalled();
    await expectAsync(saveEffort(user(), 'a', 'low')).toBeRejectedWith(jasmine.objectContaining({ status: 500 }));
  });
});
