import { TestBed } from '@angular/core/testing';
import { FakePorts, createFakePorts, provideFakePorts } from '../../../../testing/fake-ports';
import { FAKE_USER_ID } from '../../../../testing/fixtures/session.fixture';
import { DatabaseService } from './database.service';

describe('DatabaseService · usuario de cada operación', () => {
  let ports: FakePorts;
  let service: DatabaseService;

  beforeEach(() => {
    ports = createFakePorts();
    TestBed.configureTestingModule({ providers: provideFakePorts(ports) });
    service = TestBed.inject(DatabaseService);
  });

  it('las consultas usan la sesión del navegador, sin ir antes a verificarla', async () => {
    await service.getTestPlanHeaders();
    await service.getTestPlanById('plan-1');
    expect(ports.testPlans.listHeaders).toHaveBeenCalledOnceWith(FAKE_USER_ID);
    expect(ports.testPlans.getById).toHaveBeenCalledOnceWith('plan-1', FAKE_USER_ID);
    expect(ports.auth.getUser).not.toHaveBeenCalled();
  });

  it('actualizar y eliminar verifican al usuario', async () => {
    expect(await service.updateTestPlan('plan-1', { title: 'Otro' })).toBeTrue();
    expect(await service.deleteTestPlan('plan-1')).toBeTrue();
    expect(ports.auth.getUser).toHaveBeenCalledTimes(2);
    expect(ports.testPlans.delete).toHaveBeenCalledOnceWith('plan-1', FAKE_USER_ID);
  });

  it('sin sesión no consulta los planes', async () => {
    spyOn(console, 'error');
    ports.auth.getSession.and.resolveTo({ data: null, error: null });
    ports.auth.getUser.and.resolveTo({ data: null, error: null });
    await expectAsync(service.getTestPlanHeaders()).toBeRejectedWithError(/No hay usuario autenticado/);
    expect(ports.testPlans.listHeaders).not.toHaveBeenCalled();
  });
});
