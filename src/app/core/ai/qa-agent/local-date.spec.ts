import { localDate, localDateTime, todayLabel } from './local-date';

describe('Agente de QA · fechas en la hora del usuario', () => {
  it('usa el día local, no el de la fecha UTC', () => {
    const lateNight = new Date(2026, 11, 24, 23, 5);
    expect(localDate(lateNight.toISOString())).toBe('2026-12-24');
    expect(localDateTime(lateNight.toISOString())).toBe('2026-12-24 23:05');
  });

  it('sin fecha o con una que no es válida, vacío', () => {
    expect([localDate(undefined), localDate('x'), localDateTime('')]).toEqual(['', '', '']);
  });

  it('hoy lleva el día de la semana', () => {
    expect(todayLabel(new Date(2026, 11, 25, 8))).toBe('viernes, 2026-12-25');
  });
});
