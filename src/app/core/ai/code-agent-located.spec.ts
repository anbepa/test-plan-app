import { locateQuotedTexts } from './code-agent-located';

const match = (path: string, text: string, line = 30) => ({ repositoryName: 'APP_Front', path, line, text });

describe('locateQuotedTexts', () => {
  const CRITERIA = 'Opción “Ver detalle” y botón “Anular mantenimiento”';
  const setup = (
    matches: ReturnType<typeof match>[],
    read = async (_repo: string, path: string) => `=== ${path} ===\ncódigo`,
  ) => {
    const readFile = jasmine.createSpy('readFile').and.callFake(read);
    const onStart = jasmine.createSpy('onStart');
    const run = (criteria = CRITERIA, keywords = ['maintenance']) =>
      locateQuotedTexts({ search: async () => matches, readFile, onStart }, criteria, keywords);
    return { run, readFile, onStart };
  };

  it('prefiere la pantalla del módulo de la HU y entrega su código ya leído', async () => {
    const { run, readFile } = setup([
      match('/modules/platforms/list.component.ts', "text: 'Ver detalle'"),
      match('/modules/maintenance/options.ts', "text: 'Ver detalle'"),
      match('/modules/maintenance/detail.html', 'Anular mantenimiento', 5),
    ]);
    const block = await run();
    expect(readFile.calls.allArgs()).toEqual([
      ['APP_Front', '/modules/maintenance/options.ts', 10, 70],
      ['APP_Front', '/modules/maintenance/detail.html', 1, 45],
    ]);
    expect(block).toContain('CÓDIGO YA LEÍDO');
    expect(block.indexOf('maintenance/options.ts:30')).toBeLessThan(block.indexOf('platforms/list.component.ts:30'));
  });

  it('un archivo que no se pudo leer queda solo como ruta', async () => {
    const { run } = setup([match('/modules/maintenance/a.html', 'Ver detalle')], async (_repo, path) =>
      path ? `=== ${path} ===\nERROR: no existe` : '',
    );
    const block = await run();
    expect(block).toContain('/modules/maintenance/a.html:30');
    expect(block).not.toContain('CÓDIGO YA LEÍDO');
    expect(block).not.toContain('ERROR');
  });

  it('sin textos entre comillas o sin coincidencias no agrega nada', async () => {
    const { run, onStart } = setup([]);
    expect(await run('Pagar una factura')).toBe('');
    expect(onStart).not.toHaveBeenCalled();
    expect(await run()).toBe('');
  });
});
