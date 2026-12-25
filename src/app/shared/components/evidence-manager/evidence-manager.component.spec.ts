import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ToastService } from '@core/services/toast.service';
import { PlanExecution } from '@domain/models/hu-data.model';
import { AzureDevOpsEvidenceService } from '@infrastructure/driven-adapters/integrations/azure-devops-evidence.service';
import { ExportService } from '@infrastructure/helpers/export/export.service';
import { SerenityReportRecord, SerenityReportService } from '@infrastructure/helpers/export/serenity-report.service';
import { EvidenceManagerComponent } from './evidence-manager.component';

const EXECUTION = {
  id: 'exec_1',
  huId: 'hu_1',
  huTitle: 'HU de prueba',
  testCases: [],
} as unknown as PlanExecution;
const PLAN = { planId: '123', projectId: 'p1', areaPath: 'Área', planTitle: 'Plan de pruebas' };
const REPORT = {
  id: 'r1',
  status: 'completed',
  generatedAt: new Date().toISOString(),
  artifactDownloadUrl: 'https://reporte',
} as SerenityReportRecord;

describe('EvidenceManagerComponent', () => {
  let fixture: ComponentFixture<EvidenceManagerComponent>;
  let exporter: jasmine.SpyObj<ExportService>;
  let azure: jasmine.SpyObj<AzureDevOpsEvidenceService>;
  let serenity: jasmine.SpyObj<SerenityReportService>;
  let toast: jasmine.SpyObj<ToastService>;

  const find = <T extends HTMLElement>(id: string) =>
    fixture.nativeElement.querySelector(`[data-testid="evidence-${id}"]`) as T | null;
  const click = async (id: string) => {
    find(id)!.click();
    await settle();
  };
  const type = async (id: string, value: string) => {
    const field = find<HTMLInputElement>(id)!;
    field.value = value;
    field.dispatchEvent(new Event('input'));
    await settle();
  };

  async function settle(): Promise<void> {
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  /** Espera a que aparezca un aviso: la carga lee los archivos de forma asíncrona. */
  async function until(done: () => boolean): Promise<void> {
    for (let i = 0; i < 100 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    await settle();
  }

  async function open(): Promise<void> {
    fixture = TestBed.createComponent(EvidenceManagerComponent);
    fixture.componentRef.setInput('execution', EXECUTION);
    await settle();
    await click('btn-open');
  }

  beforeEach(() => {
    const file = async () => new Blob(['doc']);
    exporter = jasmine.createSpyObj<ExportService>('ExportService', {
      exportExecutionToDOCX: file(),
      exportExecutionToPDF: file(),
      exportExecutionToXLSX: file(),
    });
    azure = jasmine.createSpyObj<AzureDevOpsEvidenceService>('AzureDevOpsEvidenceService', [
      'validateTestPlan',
      'uploadAttachment',
    ]);
    azure.validateTestPlan.and.resolveTo(PLAN as Awaited<ReturnType<typeof azure.validateTestPlan>>);
    azure.uploadAttachment.and.resolveTo({ id: 'a1', url: 'https://adjunto' });
    serenity = jasmine.createSpyObj<SerenityReportService>('SerenityReportService', [
      'loadHistory',
      'checkReportStatus',
      'generateReport',
      'downloadReport',
    ]);
    serenity.loadHistory.and.resolveTo([]);
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error', 'warning', 'info']);
    TestBed.configureTestingModule({
      imports: [EvidenceManagerComponent],
      providers: [
        { provide: ExportService, useValue: exporter },
        { provide: AzureDevOpsEvidenceService, useValue: azure },
        { provide: SerenityReportService, useValue: serenity },
        { provide: ToastService, useValue: toast },
      ],
    });
  });

  it('descarga cada formato', async () => {
    await open();
    await click('btn-download-word');
    await click('btn-download-pdf');
    await click('btn-download-excel');

    expect(exporter.exportExecutionToDOCX).toHaveBeenCalledOnceWith(EXECUTION, null, undefined, false);
    expect(exporter.exportExecutionToPDF).toHaveBeenCalledTimes(1);
    expect(exporter.exportExecutionToXLSX).toHaveBeenCalledTimes(1);
    expect(toast.success.calls.allArgs().flat()).toEqual([
      'Documento Word descargado exitosamente',
      'Documento PDF descargado exitosamente',
      'Documento Excel descargado exitosamente',
    ]);
  });

  it('el menú ⋮ se cierra al pulsar fuera y con Escape, sin cerrar la ventana', async () => {
    await open();
    await click('btn-menu-word');
    expect(find('btn-upload-word')).not.toBeNull();
    document.body.click();
    await settle();
    expect(find('btn-upload-word')).toBeNull();

    await click('btn-menu-word');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
    expect(find('btn-upload-word')).toBeNull();
    expect(find('title')).not.toBeNull();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
    expect(find('title')).toBeNull();
  });

  it('carga un formato con el nombre que se arma con el ID del plan', async () => {
    await open();
    const validated = jasmine.createSpy('planValidated');
    fixture.componentInstance.planValidated.subscribe(validated);
    await click('btn-menu-word');
    await click('btn-upload-word');
    expect(find<HTMLButtonElement>('btn-submit-upload')!.disabled).toBeTrue();
    await type('input-plan-id', '123');
    expect(find<HTMLInputElement>('input-file-name')!.value).toBe('Evidencia_Word_123.docx');

    await click('btn-submit-upload');
    await until(() => toast.success.calls.count() === 2);

    expect(azure.uploadAttachment).toHaveBeenCalledOnceWith(
      '123',
      'Área',
      'Evidencia_Word_123.docx',
      btoa('doc'),
      'Plan de pruebas',
      'p1',
    );
    expect(validated).toHaveBeenCalledOnceWith('123');
    expect(toast.success).toHaveBeenCalledWith('Evidencias subidas y vinculadas correctamente');
    expect(find('btn-change-plan')).withContext('el plan queda validado para la siguiente carga').not.toBeNull();
  });

  it('carga solo los formatos marcados del paquete, con el nombre que escribió el usuario', async () => {
    await open();
    await click('btn-upload-bundle');
    await type('input-plan-id', '123');
    await type('input-file-name', 'Sprint 5: final.docx');
    await click('check-pdf');
    await click('btn-submit-upload');
    await until(() => toast.success.calls.count() === 2);

    expect(azure.uploadAttachment.calls.allArgs().map((args) => args[2])).toEqual([
      'Sprint 5_ final.docx',
      'Sprint 5_ final.xlsx',
    ]);
    expect(exporter.exportExecutionToPDF).not.toHaveBeenCalled();
  });

  it('no carga nada si el plan no existe', async () => {
    azure.validateTestPlan.and.rejectWith({ code: 'NOT_FOUND', message: 'El plan 9 no existe' });
    await open();
    await click('btn-upload-bundle');
    await type('input-plan-id', '9');
    await click('btn-submit-upload');

    expect(toast.error).toHaveBeenCalledOnceWith('El plan no existe en Azure DevOps');
    expect(azure.uploadAttachment).not.toHaveBeenCalled();
  });

  it('genera el reporte Serenity y abre su historial', async () => {
    await open();
    const history = jasmine.createSpy('openSerenityHistory');
    fixture.componentInstance.openSerenityHistory.subscribe(history);
    await click('btn-generate-serenity');

    expect(serenity.generateReport).toHaveBeenCalledOnceWith(jasmine.objectContaining({ executionId: 'exec_1' }));
    expect(history).toHaveBeenCalledTimes(1);
    expect(find('title')).withContext('la ventana de evidencias se cierra').toBeNull();
  });

  it('carga el último reporte Serenity en .zip', async () => {
    serenity.loadHistory.and.resolveTo([REPORT]);
    serenity.downloadReport.and.resolveTo(new Blob(['zip']));
    await open();
    await click('btn-menu-serenity');
    await click('btn-upload-serenity');
    await type('input-plan-id', '123');
    await click('btn-submit-upload');
    await until(() => toast.success.calls.count() === 2);

    expect(azure.uploadAttachment.calls.mostRecent().args[2]).toBe('Reporte_Serenity_123.zip');
    expect(toast.success).toHaveBeenCalledWith('Reporte Serenity cargado al plan 123');
  });
});
