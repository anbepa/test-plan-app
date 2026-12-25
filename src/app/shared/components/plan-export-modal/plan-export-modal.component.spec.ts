import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ToastService } from '@core/services/toast.service';
import { AzureDevOpsEvidenceService } from '@infrastructure/driven-adapters/integrations/azure-devops-evidence.service';
import { buildHuData } from '../../../../testing/fixtures/hu.fixture';
import { PlanExportModalComponent } from './plan-export-modal.component';

describe('PlanExportModalComponent', () => {
  let fixture: ComponentFixture<PlanExportModalComponent>;
  let azure: jasmine.SpyObj<AzureDevOpsEvidenceService>;
  let closed: jasmine.Spy;

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const text = (): string => (host().textContent ?? '').replace(/\s+/g, ' ');
  const find = <T extends HTMLElement>(id: string): T => host().querySelector<T>(`[data-testid="export-${id}"]`)!;
  const escape = (): void => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    fixture.detectChanges();
  };

  async function click(id: string): Promise<void> {
    find(id).click();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function validate(planId: string): Promise<void> {
    const input = find<HTMLInputElement>('input-plan-id');
    input.value = planId;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await click('btn-submit-azure');
  }

  beforeEach(async () => {
    spyOn(console, 'error');
    azure = jasmine.createSpyObj<AzureDevOpsEvidenceService>('AzureDevOpsEvidenceService', [
      'validateTestPlan',
      'updateTestPlanFields',
    ]);
    azure.validateTestPlan.and.resolveTo({ planId: '77', planTitle: 'Plan en Azure' } as never);
    TestBed.configureTestingModule({
      imports: [PlanExportModalComponent],
      providers: [
        { provide: AzureDevOpsEvidenceService, useValue: azure },
        { provide: ToastService, useValue: jasmine.createSpyObj('ToastService', ['success', 'error', 'warning']) },
      ],
    });
    fixture = TestBed.createComponent(PlanExportModalComponent);
    fixture.componentRef.setInput('testPlanTitle', 'Plan de saldo');
    fixture.componentRef.setInput('previewHtmlContent', '<h1>Plan de saldo</h1><p>Repositorio</p>');
    fixture.componentRef.setInput('huList', [buildHuData()]);
    closed = jasmine.createSpy('closed');
    fixture.componentInstance.closed.subscribe(closed);
    fixture.detectChanges();
    await fixture.whenStable();
  });

  it('resume el plan y Escape cierra primero la ventana de Azure y después el modal', async () => {
    expect(text()).toContain('1 HU');
    expect(text()).toContain('2 escenarios');
    expect(document.body.style.overflow).toBe('hidden');
    await click('btn-open-azure');
    expect(text()).toContain('Enviar plan a Azure DevOps');
    escape();
    expect(text()).not.toContain('Enviar plan a Azure DevOps');
    expect(closed).not.toHaveBeenCalled();
    escape();
    expect(closed).toHaveBeenCalledTimes(1);
    fixture.destroy();
    expect(document.body.style.overflow).toBe('');
  });

  it('valida el plan de Azure, lo envía sin repetir el título y recuerda el destino', async () => {
    await click('btn-open-azure');
    expect(find<HTMLButtonElement>('btn-submit-azure').disabled).toBeTrue();
    await validate(' 77 ');
    expect(azure.validateTestPlan).toHaveBeenCalledOnceWith('77');
    expect(text()).toContain('Plan validado: Plan en Azure');
    await click('btn-submit-azure');
    expect(azure.updateTestPlanFields).toHaveBeenCalledOnceWith('77', 'Plan de saldo', '<p>Repositorio</p>');
    expect(text()).toContain('Plan actualizado');
    await click('btn-submit-azure');
    expect(text()).toContain('Enviado al plan 77');
    await click('btn-change-plan');
    expect(text()).not.toContain('Plan destino');
  });

  it('explica por qué no se pudo validar o enviar y permite reintentar', async () => {
    azure.validateTestPlan.and.rejectWith({ code: 'NOT_FOUND', message: 'El plan 9 no existe' });
    await click('btn-open-azure');
    await validate('9');
    expect(find('error').textContent).toContain('El plan 9 no existe');
    azure.validateTestPlan.and.resolveTo({ planId: '77', planTitle: 'Plan en Azure' } as never);
    await validate('77');
    azure.updateTestPlanFields.and.rejectWith(new Error('Sin permiso'));
    await click('btn-submit-azure');
    expect(find('send-error').textContent).toContain('Sin permiso');
    expect(find<HTMLButtonElement>('btn-submit-azure').disabled).toBeFalse();
  });

  it('copia el plan con formato y como texto', async () => {
    const write = spyOn(navigator.clipboard, 'write').and.resolveTo();
    find('btn-copy').click();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    const [[item]] = write.calls.mostRecent().args as [ClipboardItem[]];
    expect(await (await item.getType('text/plain')).text()).toBe('PLAN DE SALDO\n\nRepositorio');
    expect(text()).toContain('Copiado');
  });
});
