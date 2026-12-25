import { TestBed } from '@angular/core/testing';
import { SessionService } from '@core/auth/session.service';
import { EvidenceStorageGateway } from '@domain/models/evidence-storage/gateway/evidence-storage.gateway';
import { ExecutionRecordsGateway } from '@domain/models/execution-records/gateway/execution-records.gateway';
import type { AssetEvidence, PlanExecution } from '@domain/models/hu-data.model';
import { buildDetailedTestCases, buildEvidence, buildExecution } from '../../../../testing/fixtures/execution.fixture';
import { ExecutionStorageService } from './execution-storage.service';

/** PNG de 1x1 píxel. */
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describe('ExecutionStorageService', () => {
  let service: ExecutionStorageService;
  let files: Map<string, Blob>;
  let evidence: jasmine.SpyObj<EvidenceStorageGateway>;
  let records: jasmine.SpyObj<ExecutionRecordsGateway>;
  let session: jasmine.SpyObj<SessionService>;
  let emitSession: (event: string, userId: string | null) => void;

  beforeEach(() => {
    files = new Map();
    evidence = jasmine.createSpyObj<EvidenceStorageGateway>('EvidenceStorageGateway', [
      'upload',
      'remove',
      'download',
      'list',
    ]);
    evidence.upload.and.callFake(async (path, blob) => {
      files.set(path, blob);
      return { data: {}, error: null };
    });
    evidence.remove.and.callFake(async (paths) => {
      paths.forEach((path) => files.delete(path));
      return { data: {}, error: null };
    });
    evidence.download.and.callFake(async (path) => {
      const blob = files.get(path);
      return blob ? { data: blob, error: null } : { data: null, error: { message: 'no existe' } as never };
    });
    evidence.list.and.callFake(async (folder) => {
      const names = new Map<string, string | null>();
      for (const path of files.keys()) {
        if (!path.startsWith(`${folder}/`)) continue;
        const [first, ...rest] = path.slice(folder.length + 1).split('/');
        names.set(first, rest.length ? null : first);
      }
      return { data: Array.from(names, ([name, id]) => ({ name, id })), error: null };
    });
    records = jasmine.createSpyObj<ExecutionRecordsGateway>('ExecutionRecordsGateway', [
      'listByUser',
      'listSummaries',
      'get',
      'upsert',
      'delete',
    ]);
    records.upsert.and.resolveTo({ data: null, error: null });
    records.delete.and.resolveTo({ data: null, error: null });
    session = jasmine.createSpyObj<SessionService>('SessionService', ['onChange', 'currentUserId', 'refresh']);
    session.currentUserId.and.resolveTo('u1');
    session.onChange.and.callFake(((listener: typeof emitSession) => {
      emitSession = listener;
    }) as never);

    TestBed.configureTestingModule({
      providers: [
        { provide: EvidenceStorageGateway, useValue: evidence },
        { provide: ExecutionRecordsGateway, useValue: records },
        { provide: SessionService, useValue: session },
      ],
    });
    service = TestBed.inject(ExecutionStorageService);
  });

  const row = (execution: PlanExecution) => ({
    id: execution.id,
    hu_id: execution.huId,
    hu_title: execution.huTitle,
    execution_data: execution,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-02T00:00:00Z',
  });

  describe('ejecuciones', () => {
    it('guarda de inmediato sin las imágenes en la fila', async () => {
      const execution = buildExecution();
      execution.testCases[0].steps[0].evidences = [buildEvidence('ev-1', { description: 'Pantalla' })];
      await service.saveExecutionNow(execution);

      const saved = records.upsert.calls.mostRecent().args[0] as { user_id: string; execution_data: PlanExecution };
      expect(saved.user_id).toBe('u1');
      const stored = saved.execution_data.testCases[0].steps[0].evidences[0];
      expect(stored).toEqual(jasmine.objectContaining({ id: 'ev-1', description: 'Pantalla', base64Data: '' }));
      expect(execution.testCases[0].steps[0].evidences[0].base64Data).not.toBe('');
    });

    it('agrupa guardados seguidos y conserva solo el último', async () => {
      jasmine.clock().install();
      try {
        const execution = buildExecution({ huTitle: 'uno' });
        const first = service.saveExecution(execution);
        execution.huTitle = 'dos';
        const second = service.saveExecution(execution);
        jasmine.clock().tick(500);
        await Promise.all([first, second]);
      } finally {
        jasmine.clock().uninstall();
      }
      expect(records.upsert).toHaveBeenCalledTimes(1);
      expect((records.upsert.calls.mostRecent().args[0] as { hu_title: string }).hu_title).toBe('dos');
    });

    it('lee una ejecución y completa los campos que falten con los de la fila', async () => {
      const execution = { ...buildExecution(), createdAt: 0, deletedTestCaseDbIds: undefined };
      records.get.and.resolveTo({ data: row(execution) as never, error: null });
      const loaded = await service.getExecution('exec_1');
      expect(records.get).toHaveBeenCalledWith('exec_1', 'u1');
      expect(loaded?.createdAt).toBe(Date.parse('2026-01-01T00:00:00Z'));
      expect(loaded?.deletedTestCaseDbIds).toEqual([]);
    });

    it('refresca la sesión y reintenta si el token venció', async () => {
      records.listByUser.and.returnValues(
        Promise.resolve({ data: null, error: { code: 'PGRST301', message: 'JWT expired' } as never }),
        Promise.resolve({ data: [row(buildExecution())] as never, error: null }),
      );
      expect((await service.getExecutionsByHU('HU-100')).length).toBe(1);
      expect(session.refresh).toHaveBeenCalledTimes(1);
      expect(records.listByUser).toHaveBeenCalledWith('u1', 'HU-100');
    });

    it('devuelve null si falla la lectura, o el error real si se pide', async () => {
      records.get.and.resolveTo({ data: null, error: { code: '42501', message: 'sin permiso' } as never });
      expect(await service.getExecution('x')).toBeNull();
      await expectAsync(service.getExecution('x', { throwOnError: true })).toBeRejectedWithError('sin permiso');
    });

    it('elimina la ejecución con los archivos de su carpeta', async () => {
      files.set('u1/exec_1/ev-1.webp', new Blob(['a']));
      files.set('u1/otra/ev-2.webp', new Blob(['b']));
      await service.deleteExecution('exec_1');
      expect(Array.from(files.keys())).toEqual(['u1/otra/ev-2.webp']);
      expect(records.delete).toHaveBeenCalledWith('exec_1', 'u1');
    });

    it('crea una ejecución pendiente a partir de los casos', () => {
      const created = service.createPlanExecution('HU-1', 'Título', buildDetailedTestCases());
      expect(created.id).toMatch(/^exec_\d+_/);
      expect(created.testCases[0]).toEqual(
        jasmine.objectContaining({ testCaseId: 'tc_0', dbId: 'case-1', status: 'pending' }),
      );
      expect(created.testCases[0].steps[1]).toEqual(
        jasmine.objectContaining({ stepId: 'Login_exitoso_step_1', status: 'pending', evidences: [] }),
      );
    });
  });

  describe('evidencias', () => {
    const paths = () => Array.from(files.keys()).sort();

    it('sube la imagen comprimida y sus datos a la carpeta de la ejecución activa', async () => {
      service.setActiveExecutionId('exec_1');
      const image = buildEvidence('ev-1', { base64Data: PNG });
      await service.saveImage(image);
      expect(paths()).toEqual(['u1/exec_1/ev-1.meta.json', 'u1/exec_1/ev-1.webp']);
      expect(service.getCachedImage('ev-1')).toEqual(image);
    });

    it('sube los datos tabulares como JSON, y a "unassigned" si no hay ejecución activa', async () => {
      await service.saveImage({ id: 'csv-1', stepId: 's', type: 'csv', tabularData: [['a']] } as AssetEvidence);
      expect(paths()).toEqual(['u1/unassigned/csv-1.json']);
    });

    it('descarga una imagen con sus datos y la deja en caché', async () => {
      files.set('u1/exec_1/ev-1.png', new Blob(['x'], { type: 'image/png' }));
      files.set('u1/exec_1/ev-1.meta.json', new Blob([JSON.stringify({ stepId: 's9', naturalWidth: 80 })]));
      const image = await service.getImage('ev-1');
      expect(image).toEqual(jasmine.objectContaining({ id: 'ev-1', stepId: 's9', naturalWidth: 80 }));
      expect(image?.base64Data).toMatch(/^data:image\/png;base64,/);
      evidence.download.calls.reset();
      expect(await service.getImage('ev-1')).toBe(image);
      expect(evidence.download).not.toHaveBeenCalled();
    });

    it('busca solo en la carpeta de la ejecución abierta', async () => {
      files.set('u1/exec_1/ev-1.png', new Blob(['x'], { type: 'image/png' }));
      files.set('u1/exec_1/ev-2.png', new Blob(['y'], { type: 'image/png' }));
      files.set('u1/exec_2/ev-3.png', new Blob(['z'], { type: 'image/png' }));
      service.setActiveExecutionId('exec_1');
      await service.hydrateStepEvidence([buildEvidence('ev-1'), buildEvidence('ev-2')]);
      expect(evidence.list.calls.allArgs().map(([folder]) => folder)).toEqual(['u1/exec_1']);

      expect((await service.getImage('ev-3'))?.base64Data).toMatch(/^data:image/);
      expect(evidence.list.calls.allArgs().map(([folder]) => folder)).toEqual([
        'u1/exec_1',
        'u1',
        'u1/exec_1',
        'u1/exec_2',
      ]);
    });

    it('si falla el listado vuelve a intentarlo la próxima vez', async () => {
      const down = { data: null, error: { message: 'sin red' } as never };
      service.setActiveExecutionId('exec_1');
      evidence.list.and.resolveTo(down);
      expect(await service.getImage('ev-1')).toBeNull();
      evidence.list.and.resolveTo({ data: [{ name: 'ev-1.png', id: 'x' }], error: null });
      files.set('u1/exec_1/ev-1.png', new Blob(['x'], { type: 'image/png' }));
      expect((await service.getImage('ev-1'))?.base64Data).toMatch(/^data:image/);
    });

    it('lista las carpetas una sola vez aunque falten varias imágenes', async () => {
      files.set('u1/exec_1/ev-1.png', new Blob(['x']));
      expect(await service.getImage('no-1')).toBeNull();
      expect(await service.getImage('no-2')).toBeNull();
      expect(evidence.list).toHaveBeenCalledTimes(2);
    });

    it('completa las evidencias de un paso y de toda la ejecución informando el avance', async () => {
      files.set('u1/exec_1/ev-1.png', new Blob(['x'], { type: 'image/png' }));
      files.set('u1/exec_1/ev-2.png', new Blob(['y'], { type: 'image/png' }));
      const [hydrated] = await service.hydrateStepEvidence([
        buildEvidence('ev-1', { base64Data: '', stepId: 'original' }),
      ]);
      expect(hydrated.base64Data).toMatch(/^data:image/);
      expect(hydrated.stepId).toBe('original');

      const execution = buildExecution();
      execution.testCases[1].steps[0].evidences = [buildEvidence('ev-2', { base64Data: '' })];
      const onProgress = jasmine.createSpy('onProgress');
      await service.hydrateAllEvidence(execution, { onProgress });
      expect(execution.testCases[1].steps[0].evidences[0].base64Data).toMatch(/^data:image/);
      expect(onProgress).toHaveBeenCalledOnceWith(1, 1);
    });

    it('elimina la imagen con sus datos y limpia huérfanas', async () => {
      service.setActiveExecutionId('exec_1');
      await service.saveImage(buildEvidence('ev-1', { base64Data: PNG }));
      await service.saveImage(buildEvidence('ev-2', { base64Data: PNG }));
      await service.deleteImage('ev-1');
      expect(paths()).toEqual(['u1/exec_1/ev-2.meta.json', 'u1/exec_1/ev-2.webp']);
      expect(service.getCachedImage('ev-1')).toBeNull();
      await service.cleanupOrphanedImages(['ev-2']);
      expect(paths()).toEqual([]);
    });

    it('olvida las imágenes al cambiar de sesión', async () => {
      await service.saveImage(buildEvidence('ev-1', { base64Data: PNG }));
      emitSession('SIGNED_OUT', null);
      expect(service.getCachedImage('ev-1')).toBeNull();
    });
  });
});
