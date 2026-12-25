import { formatDateTime, timeAgo } from './date-time';

describe('date-time', () => {
  it('escribe el tiempo transcurrido', () => {
    const ago = (minutes: number) => timeAgo(new Date(Date.now() - minutes * 60_000).toISOString());
    expect([ago(0), ago(5), ago(3 * 60), ago(25 * 60), ago(72 * 60), ago(60 * 24 * 40)]).toEqual([
      'hace unos segundos',
      'hace 5 min',
      'hace 3 h',
      'ayer',
      'hace 3 días',
      '',
    ]);
    expect(timeAgo('')).toBe('');
  });

  it('escribe la fecha con su hora', () => {
    expect(formatDateTime(new Date(2026, 0, 5, 14, 30).getTime())).toBe('05 ene 2026 14:30');
    expect(formatDateTime(undefined)).toBe('—');
  });
});
