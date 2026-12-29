import { evidenceFromFile, type EvidenceFile } from './evidence-from-file';

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function textFile(name: string, text: string, extra: Partial<EvidenceFile> = {}): EvidenceFile {
  const bytes = new Uint8Array(new TextEncoder().encode(text));
  return { name, kind: 'text', type: '', base64: '', bytes, ...extra };
}

describe('evidenceFromFile', () => {
  it('guarda una imagen con su tamaño y su descripción', async () => {
    const image = await evidenceFromFile(
      textFile('cp1.png', '', { kind: 'image', type: 'image/png', base64: PIXEL, description: ' Saldo ' }),
      'paso_1',
    );
    expect(image).toEqual(
      jasmine.objectContaining({ stepId: 'paso_1', type: 'image', fileName: 'cp1.png', description: 'Saldo' }),
    );
    expect([image.naturalWidth, image.naturalHeight]).toEqual([1, 1]);
    expect(image.base64Data).toBe(`data:image/png;base64,${PIXEL}`);
    await expectAsync(
      evidenceFromFile(textFile('rota.png', '', { kind: 'image', type: 'image/png', base64: 'AAAA' }), 'p'),
    ).toBeRejectedWithError(/no es una imagen válida/);
  });

  it('de un log guarda las líneas pedidas con su número', async () => {
    const log = await evidenceFromFile(textFile('app.log', 'uno\ndos\ntres\n', { lines: { from: 2, to: 9 } }), 'p');
    expect(log.type).toBe('csv');
    expect(log.tabularData).toEqual([
      ['Línea', 'app.log'],
      ['2', 'dos'],
      ['3', 'tres'],
    ]);
  });

  it('un log demasiado largo o un rango vacío no se guardan', async () => {
    const long = Array.from({ length: 400 }, () => 'x').join('\n');
    await expectAsync(evidenceFromFile(textFile('a.log', long), 'p')).toBeRejectedWithError(/indica las líneas/);
    await expectAsync(
      evidenceFromFile(textFile('a.log', 'uno', { lines: { from: 5, to: 6 } }), 'p'),
    ).toBeRejectedWithError(/no hay nada/);
  });

  it('un CSV queda como la tabla que carga la pantalla', async () => {
    const table = await evidenceFromFile(textFile('d.csv', 'nit,valor\n900,15', { kind: 'table' }), 'p');
    expect(table.tabularData).toEqual([
      ['nit', 'valor'],
      ['900', '15'],
    ]);
    expect(table.csvConfig?.hasHeader).toBeTrue();
  });
});
