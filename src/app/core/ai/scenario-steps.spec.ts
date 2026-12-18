import { formatScenarioTitles, normalizeSteps, rawStepsOf } from './scenario-steps';

/** Fija el comportamiento que tenía el generador antes de extraer la lógica. */
describe('scenario-steps', () => {
  it('arreglo de textos: quita la numeración y renumera', () => {
    expect(normalizeSteps(['1. Abrir', '2) Llenar', '', '  3- Enviar '])).toEqual([
      { numero_paso: 1, accion: 'Abrir' },
      { numero_paso: 2, accion: 'Llenar' },
      { numero_paso: 3, accion: 'Enviar' },
    ]);
  });

  it('arreglo de objetos con distintos nombres de campo', () => {
    expect(
      normalizeSteps([{ accion: 'A' }, { action: 'B', numero_paso: 7 }, { descripcion: 'C' }, { otro: 'x' }, null]),
    ).toEqual([
      { numero_paso: 1, accion: 'A' },
      { numero_paso: 2, accion: 'B' },
      { numero_paso: 3, accion: 'C' },
    ]);
  });

  it('texto con saltos de línea o punto y coma', () => {
    expect(normalizeSteps('Abrir\nLlenar;Enviar')).toEqual([
      { numero_paso: 1, accion: 'Abrir' },
      { numero_paso: 2, accion: 'Llenar' },
      { numero_paso: 3, accion: 'Enviar' },
    ]);
  });

  it('objeto con steps o con valores sueltos', () => {
    expect(normalizeSteps({ steps: ['Uno'] })).toEqual([{ numero_paso: 1, accion: 'Uno' }]);
    expect(normalizeSteps({ a: 'Uno', b: 'Dos' })).toEqual([
      { numero_paso: 1, accion: 'Uno' },
      { numero_paso: 2, accion: 'Dos' },
    ]);
  });

  it('sin pasos útiles devuelve "Paso no descrito"', () => {
    const fallback = [{ numero_paso: 1, accion: 'Paso no descrito' }];
    expect(normalizeSteps(undefined)).toEqual(fallback);
    expect(normalizeSteps([])).toEqual(fallback);
    expect(normalizeSteps([{ x: 1 }])).toEqual(fallback);
    expect(normalizeSteps({ steps: [] })).toEqual(fallback);
    expect(normalizeSteps(42)).toEqual(fallback);
  });

  it('texto vacío devuelve "Paso no descrito"; texto con líneas vacías útiles no', () => {
    expect(normalizeSteps('   ')).toEqual([{ numero_paso: 1, accion: 'Paso no descrito' }]);
    // Igual que antes: si hay líneas pero ninguna sirve, queda vacío (no se agrega el paso de relleno).
    expect(normalizeSteps('1.\n2)')).toEqual([]);
  });

  it('rawStepsOf acepta los nombres alternativos del campo', () => {
    expect(rawStepsOf({ pasos: ['a'] })).toEqual(['a']);
    expect(rawStepsOf({ steps: ['s'], pasos: ['p'] })).toEqual(['s']);
    expect(rawStepsOf({})).toBeUndefined();
  });

  it('formatScenarioTitles numera los títulos', () => {
    expect(formatScenarioTitles(['A', 'B'])).toBe('1. A\n2. B');
    expect(formatScenarioTitles([])).toBe('No se generaron escenarios.');
  });
});
