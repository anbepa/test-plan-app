import { DetailedTestCase } from '@domain/models/hu-data.model';
import { applyScenarioOps, describeScenarios, scenariosSignature } from './hu-scenario-ops';

function tc(title: string, steps: string[], extra: Partial<DetailedTestCase> = {}): DetailedTestCase {
  return {
    title,
    preconditions: `Pre ${title}`,
    expectedResults: `Esperado ${title}`,
    steps: steps.map((accion, i) => ({ numero_paso: i + 1, accion, dbId: `${title}-s${i + 1}` })),
    dbId: `db-${title}`,
    ...extra,
  };
}

const MATRIX = (): DetailedTestCase[] => [
  tc('A', ['Ingresar al menú', 'Cargar el archivo', 'Verificar el mensaje']),
  tc('B', ['Abrir la pantalla', 'Consultar la factura']),
  tc('C', ['Paso único']),
];

describe('applyScenarioOps · CRUD de la matriz', () => {
  it('update_case acepta el campo como field + text', () => {
    const res = applyScenarioOps(MATRIX(), [{ op: 'update_case', case: 1, field: 'title', text: 'Nuevo título' }]);
    expect(res.errors).toEqual([]);
    expect(res.cases[0].title).toBe('Nuevo título');
  });

  it('agrega una anotación a un paso sin reescribirlo y conserva los ids', () => {
    const res = applyScenarioOps(MATRIX(), [
      {
        op: 'append_text',
        case: 1,
        step: 2,
        field: 'step',
        text: 'Validar en BD: SELECT * FROM tbl_receivable WHERE invoice_number = :factura',
      },
    ]);
    expect(res.errors).toEqual([]);
    expect(res.cases[0].steps[1].accion).toBe(
      'Cargar el archivo. Validar en BD: SELECT * FROM tbl_receivable WHERE invoice_number = :factura',
    );
    expect(res.cases[0].steps[1].dbId).toBe('A-s2');
    expect(res.cases[0].dbId).toBe('db-A');
    expect(res.changes[0]).toEqual(
      jasmine.objectContaining({ kind: 'update', target: 'CP1 · paso 2', before: 'Cargar el archivo' }),
    );
  });

  it('usa la numeración previa a la llamada aunque se borre e inserte en la misma llamada', () => {
    const res = applyScenarioOps(MATRIX(), [
      { op: 'delete_case', case: 1 },
      { op: 'update_step', case: 3, step: 1, text: 'Paso reescrito' }, // CP3 = «C» aunque CP1 se borre
      { op: 'delete_step', case: 2, step: 1 },
      { op: 'add_step', case: 2, after_step: 0, text: 'Iniciar sesión' },
      { op: 'add_step', case: 2, text: 'Cerrar sesión' },
      {
        op: 'add_case',
        position: 1,
        title: 'Nuevo negativo',
        steps: ['Cargar archivo inválido'],
        expected_results: 'Se rechaza',
      },
    ]);
    expect(res.errors).toEqual([]);
    expect(res.cases.map((c) => c.title)).toEqual(['Nuevo negativo', 'B', 'C']);
    expect(res.cases[1].steps.map((s) => s.accion)).toEqual([
      'Iniciar sesión',
      'Consultar la factura',
      'Cerrar sesión',
    ]);
    expect(res.cases[1].steps.map((s) => s.numero_paso)).toEqual([1, 2, 3]);
    expect(res.cases[2].steps[0].accion).toBe('Paso reescrito');
    expect(res.cases[0].dbId).toBeUndefined();
    expect(res.changes.length).toBe(6);
  });

  it('inserta un paso después de otro y actualiza campos del escenario', () => {
    const res = applyScenarioOps(MATRIX(), [
      { op: 'add_step', case: 1, after_step: 1, text: 'Seleccionar Cambio de comisión' },
      { op: 'update_case', case: 1, title: 'A editado', expected_results: 'Carga exitosa' },
      { op: 'append_text', case: 2, field: 'preconditions', text: 'Factura en estado vigente' },
    ]);
    expect(res.cases[0].steps.map((s) => s.accion)).toEqual([
      'Ingresar al menú',
      'Seleccionar Cambio de comisión',
      'Cargar el archivo',
      'Verificar el mensaje',
    ]);
    expect(res.cases[0].title).toBe('A editado');
    expect(res.cases[0].expectedResults).toBe('Carga exitosa');
    expect(res.cases[1].preconditions).toBe('Pre B. Factura en estado vigente');
  });

  it('es atómica: si una operación es inválida no aplica ninguna y explica por qué', () => {
    const original = MATRIX();
    const res = applyScenarioOps(original, [
      { op: 'update_step', case: 1, step: 1, text: 'cambio válido' },
      { op: 'delete_step', case: 2, step: 9 },
      { op: 'update_case', case: 7, title: 'x' },
    ]);
    expect(res.cases).toBe(original);
    expect(res.changes).toEqual([]);
    expect(res.errors.length).toBe(2);
    expect(res.errors[0]).toContain('paso 9 no existe en CP2');
    expect(res.errors[1]).toContain('CP7 no existe');
  });

  it('no deja la matriz vacía ni escenarios sin pasos', () => {
    expect(applyScenarioOps(MATRIX(), [{ op: 'delete_step', case: 3, step: 1 }]).errors[0]).toContain(
      'quedaría sin pasos',
    );
    expect(applyScenarioOps([tc('Solo', ['x'])], [{ op: 'delete_case', case: 1 }]).errors[0]).toContain(
      'sin escenarios',
    );
    expect(applyScenarioOps(MATRIX(), [{ op: 'add_case', title: 'Sin pasos', steps: [] }]).errors[0]).toContain(
      'al menos un paso',
    );
  });

  it('describe la matriz numerada y la firma detecta cambios', () => {
    const text = describeScenarios(MATRIX(), [2]);
    expect(text).toContain('CP2 · B');
    expect(text).toContain('  2. Consultar la factura');
    expect(text).not.toContain('CP1 · A');
    const edited = applyScenarioOps(MATRIX(), [{ op: 'update_step', case: 1, step: 1, text: 'otro' }]).cases;
    expect(scenariosSignature(MATRIX())).toBe(scenariosSignature(MATRIX()));
    expect(scenariosSignature(edited)).not.toBe(scenariosSignature(MATRIX()));
  });
});
