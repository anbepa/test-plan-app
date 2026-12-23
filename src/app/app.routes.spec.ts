import { routes } from './app.routes';

describe('routes', () => {
  it('contiene exactamente las direcciones de la app, con ** al final', () => {
    const paths = routes.map((r) => r.path);
    const expected = [
      'auth',
      '',
      'welcome',
      'generator',
      'refiner',
      'viewer',
      'viewer/hu-scenarios',
      'viewer/test-runs',
      'viewer/execute-plan',
      'viewer/general-sections/:id',
      'viewer/risk-strategy/:id',
      'preview/:id',
      'manual-execution',
      'configuracion',
      'agente-qa',
      '**',
    ];
    expect([...paths].sort()).toEqual([...expected].sort());
    expect(paths[paths.length - 1]).toBe('**');
  });
});
