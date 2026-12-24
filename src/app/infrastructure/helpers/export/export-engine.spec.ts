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

    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['Escenarios', '1. Pago exitoso', '2. Escenario 2']);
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
