import * as ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { ExecutionStorageService } from '@domain/usecases/data/execution-storage.service';
import type { AssetEvidence, PlanExecution } from '@domain/models/hu-data.model';
import { ExportEngine } from './export-engine';

/** PNG de 1x1 píxel. */
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const evidence = (id: string, extra: Partial<AssetEvidence> = {}) =>
  ({ id, type: 'image', base64Data: PNG, naturalWidth: 800, naturalHeight: 600, ...extra }) as AssetEvidence;

const step = (n: number, accion: string, extra: object = {}) => ({
  stepId: `s${n}`,
  numero_paso: n,
  accion,
  status: 'completed',
  evidences: [] as AssetEvidence[],
  notes: '',
  ...extra,
});

const execution = () =>
  ({
    id: 'exec-1',
    huId: 'HU-1',
    huTitle: 'Pago de facturas',
    createdAt: 1,
    updatedAt: 1,
    testCases: [
      {
        testCaseId: 'tc-1',
        title: 'Pago exitoso',
        expectedResults: 'El pago queda registrado',
        steps: [
          step(1, 'Abrir la pantalla'),
          step(2, 'Pagar', {
            evidences: [evidence('e1', { description: 'Pantalla de pago' }), evidence('e2'), evidence('e3')],
            evidenceColumns: 2,
            evidenceRows: 1,
            notes: 'Se pagó con tarjeta',
          }),
          step(3, 'Revisar datos', {
            evidences: [
              {
                id: 'e4',
                type: 'csv',
                tabularData: [
                  ['Cuenta', 'Valor'],
                  ['123', '50'],
                ],
              } as unknown as AssetEvidence,
            ],
          }),
        ],
      },
      { testCaseId: 'tc-2', title: '', expectedResults: '', steps: [] },
    ],
  }) as unknown as PlanExecution;

const hu = () =>
  ({
    id: 'HU-1',
    title: 'Pago de facturas',
    detailedTestCases: [
      {
        title: 'Pago exitoso',
        preconditions: 'Tener saldo',
        expectedResults: 'Pago registrado',
        steps: [{ numero_paso: 1, accion: 'Abrir la pantalla' }],
      },
    ],
  }) as never;

describe('ExportEngine', () => {
  let storage: jasmine.SpyObj<ExecutionStorageService>;
  let engine: ExportEngine;

  beforeEach(() => {
    storage = jasmine.createSpyObj<ExecutionStorageService>('ExecutionStorageService', [
      'indexExecution',
      'hydrateStepEvidence',
      'getCachedImage',
    ]);
    storage.getCachedImage.and.returnValue(null as never);
    engine = new ExportEngine(storage);
  });

  const documentXml = async (blob: Blob) =>
    (await JSZip.loadAsync(await blob.arrayBuffer())).file('word/document.xml')!.async('string');

  it('exporta la ejecución a Word con escenarios, evidencias en cuadrícula, notas y datos', async () => {
    const progress = jasmine.createSpy('progress');
    const xml = await documentXml((await engine.exportExecutionToDOCX(execution(), hu(), progress, true)) as Blob);

    for (const text of [
      'Nombre de hu: Pago de facturas',
      'Reporte de Ejecución de Pruebas',
      '1. Pago exitoso',
      '2. Escenario 2',
      '1. Abrir la pantalla',
      'Imagen de la evidencias',
      'Pantalla de pago',
      'Se pagó con tarjeta',
      'Cuenta',
      'El pago queda registrado',
    ]) {
      expect(xml).withContext(text).toContain(text);
    }
    expect(xml.match(/<pic:pic /g)?.length).toBe(3);
    expect(storage.indexExecution).toHaveBeenCalledOnceWith(execution().id);
    expect(progress.calls.allArgs()).toEqual([
      [1, 2],
      [2, 2],
    ]);
  });

  it('exporta la ejecución a Excel: resumen y una hoja por escenario con sus imágenes', async () => {
    const blob = (await engine.exportExecutionToXLSX(execution(), null, undefined, true)) as Blob;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await blob.arrayBuffer());

    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([
      'Escenarios',
      '1. Pago exitoso',
      'Datos 1',
      '2. Escenario 2',
    ]);
    // Los datos van en su hoja, y el paso enlaza a ella.
    expect(workbook.getWorksheet('Datos 1')!.getCell('B2').value).toBe('50');
    const sheet = workbook.worksheets[1];
    expect(sheet.getImages().length).toBe(3);
    const values: string[] = [];
    sheet.eachRow((row) => values.push(String(row.getCell(1).value ?? '')));
    expect(values).toContain('2. Pagar');
    expect(values).toContain('Nota: Se pagó con tarjeta');
    expect(values).toContain('Resultado Esperado: El pago queda registrado');
  });

  it('exporta la ejecución a PDF con la portada y una página por escenario', async () => {
    const blob = (await engine.exportExecutionToPDF(execution(), hu(), undefined, true)) as Blob;
    expect(blob.type).toBe('application/pdf');
    const pages = (await blob.text()).match(/\/Type \/Page\b/g)?.length ?? 0;
    expect(pages).toBeGreaterThanOrEqual(3);
  });

  describe('nada se recorta', () => {
    const picture = (width: number, height: number, type = 'png') => {
      const canvas = Object.assign(document.createElement('canvas'), { width, height });
      canvas.getContext('2d')!.fillRect(0, 0, width, height);
      return canvas.toDataURL(`image/${type}`);
    };
    const withStep = (extra: object) => {
      const data = execution();
      data.testCases = [{ ...data.testCases[0], steps: [step(1, 'Paso', extra)] }] as never;
      return data;
    };

    it('Word: la tabla lleva anchos fijos y cada imagen cabe en su columna, con sus medidas reales', async () => {
      // La evidencia dice 800x600, pero la imagen es de 1200x300.
      const evidences = [1, 2, 3].map((n) => evidence(`e${n}`, { base64Data: picture(1200, 300, 'webp') }));
      const data = withStep({ evidences, evidenceColumns: 3 });
      const blob = (await engine.exportExecutionToDOCX(data, null, undefined, true)) as Blob;
      const xml = await documentXml(blob);
      expect(xml).toContain('<w:tblLayout w:type="fixed"/>');
      const columns = [...xml.matchAll(/<w:gridCol w:w="(\d+)"\/>/g)].map(([, width]) => Number(width)).slice(-3);
      const sizes = [...xml.matchAll(/<wp:extent cx="(\d+)" cy="(\d+)"\/>/g)];
      expect(sizes.length).toBe(3);
      sizes.forEach(([, width, height], i) => {
        expect(Number(width) / 635).toBeLessThan(columns[i]); // 635 EMU por twip
        expect(Number(width) / Number(height)).toBeCloseTo(4, 0);
      });
      const files = Object.keys((await JSZip.loadAsync(await blob.arrayBuffer())).files);
      expect(files.some((file) => file.endsWith('.webp'))).toBeFalse();
      expect(files.some((file) => file.endsWith('.jpg'))).toBeTrue();
    });

    it('Excel: ninguna fila pasa del máximo de 409 pt ni la imagen se sale de su fila', async () => {
      const data = withStep({ evidences: [evidence('e1', { base64Data: picture(400, 1200) })] });
      const blob = (await engine.exportExecutionToXLSX(data, null, undefined, true)) as Blob;
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(await blob.arrayBuffer());
      const sheet = workbook.worksheets[1];
      const { ext } = sheet.getImages()[0].range as unknown as { ext: { height: number } };
      const tallest = Math.max(...[1, 2, 3, 4, 5].map((row) => sheet.getRow(row).height ?? 0));
      expect(tallest).toBeLessThanOrEqual(409);
      expect(ext.height * 0.75).toBeLessThan(tallest);
    });

    it('PDF: una tabla que no cabe en una página sigue en la siguiente', async () => {
      const pagesWith = async (rows: number) => {
        const tabularData = Array.from({ length: rows }, (_, i) => [`fila ${i}`, 'dato']);
        const data = withStep({ evidences: [{ id: 'c', type: 'csv', tabularData }], notes: 'Nota larga '.repeat(80) });
        const blob = (await engine.exportExecutionToPDF(data, null, undefined, true)) as Blob;
        return (await blob.text()).match(/\/Type \/Page\b/g)!.length;
      };
      expect(await pagesWith(5)).toBe(2);
      expect(await pagesWith(300)).toBeGreaterThan(4);
    });

    it('PDF: con muchas filas las imágenes pasan a otra página en vez de encogerse', async () => {
      const evidences = Array.from({ length: 7 }, (_, n) => evidence(`e${n}`, { base64Data: picture(1600, 900) }));
      const blob = (await engine.exportExecutionToPDF(withStep({ evidences }), null, undefined, true)) as Blob;
      expect((await blob.text()).match(/\/Type \/Page\b/g)!.length).toBe(4);
      expect(blob.size).toBeLessThan(1_000_000);
    });
  });

  it('las tablas de Excel conservan colores, letra y celdas combinadas', async () => {
    const table = {
      id: 'x',
      type: 'csv',
      fileName: 'facturas.xlsx',
      tabularData: [
        ['Reporte', ''],
        ['Aprobada', '$ 10'],
      ],
      csvConfig: { hasHeader: false, delimiter: ',' },
      tableFormat: {
        columnWidths: [120, 80],
        styles: [{}, { fill: '#1F4E78', color: '#FFFFFF', bold: true, align: 'center' }, { fill: '#C6EFCE' }],
        cells: [
          [1, 1],
          [2, 0],
        ],
        merges: [{ row: 0, column: 0, rows: 1, columns: 2 }],
      },
    } as AssetEvidence;
    const data = execution();
    data.testCases[0].steps[2].evidences = [table];

    const xml = await documentXml((await engine.exportExecutionToDOCX(data, null, undefined, true)) as Blob);
    expect(xml).toContain('<w:gridSpan w:val="2"/>');
    expect(xml).toMatch(/w:fill="1F4E78"/);
    expect(xml).toMatch(/w:fill="C6EFCE"/);
    expect(xml).toMatch(/w:color w:val="FFFFFF"/);

    const workbook = new ExcelJS.Workbook();
    const blob = (await engine.exportExecutionToXLSX(data, null, undefined, true)) as Blob;
    await workbook.xlsx.load(await blob.arrayBuffer());
    const sheet = workbook.getWorksheet('Datos 1')!;
    expect(sheet.getCell('B1').master.address).toBe('A1');
    expect(sheet.getCell('A1').font.bold).toBeTrue();
    expect((sheet.getCell('A2').fill as ExcelJS.FillPattern).fgColor?.argb).toBe('FFC6EFCE');
    await expectAsync(engine.exportExecutionToPDF(data, null, undefined, true)).toBeResolved();
  });

  it('usa la imagen en caché cuando la evidencia no la trae', async () => {
    storage.getCachedImage.and.returnValue({ base64Data: PNG } as never);
    const data = execution();
    data.testCases[0].steps[1].evidences = [evidence('e1', { base64Data: undefined })];
    const xml = await documentXml((await engine.exportExecutionToDOCX(data, null, undefined, true)) as Blob);
    expect(xml.match(/<pic:pic /g)?.length).toBe(1);
  });

  it('rechaza exportar sin casos de prueba', async () => {
    const empty = { ...execution(), testCases: [] };
    const message = 'No hay casos de prueba para exportar';
    await expectAsync(engine.exportExecutionToDOCX(empty, null)).toBeRejectedWithError(message);
    await expectAsync(engine.exportExecutionToPDF(empty, null)).toBeRejectedWithError(message);
    await expectAsync(engine.exportExecutionToXLSX(empty, null)).toBeRejectedWithError(message);
    await expectAsync(engine.exportToDOCX({ detailedTestCases: [] } as never)).toBeRejectedWithError(message);
    expect(() => engine.exportScenariosToPDF({ detailedTestCases: [] } as never)).toThrowError(message);
  });
});
