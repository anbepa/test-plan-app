import { parseCsv, readCsvTable } from './csv-table';

describe('csv-table', () => {
  it('detecta el separador, respeta comillas, saltos dentro de una celda y celdas vacías', () => {
    expect(readCsvTable('a;b;c\r\n1;;"x;y"\r\n"di ""hola""";"dos\nlíneas";z')).toEqual([
      ['a', 'b', 'c'],
      // eslint-disable-next-line no-sparse-arrays
      ['1', , 'x;y'],
      ['di "hola"', 'dos\nlíneas', 'z'],
    ]);
    expect(readCsvTable('a\tb\n1\t2')[1]).toEqual(['1', '2']);
    expect(readCsvTable('sep=|\na|b,c\n1|2')[0]).toEqual(['a', 'b,c']);
  });

  it('da formato a los números, menos a los códigos', () => {
    const [, row] = readCsvTable('valor,nit,account_number,descuento,saldo\n1234567.5,900123456,45001,50%,(25)');
    expect(row).toEqual(['1,234,567.5', '900123456', '45001', '0.5', '-25']);
  });

  it('escribe las fechas completas, también las de Excel', () => {
    const [, row] = readCsvTable('fecha_date,created_at,otro\n1/31/2024,2024-01-05 10:20:30,Cuenta 1');
    expect(row).toEqual(['2024-01-31 00:00:00.000', '2024-01-05 10:20:30.000', 'Cuenta 1']);
    expect(readCsvTable('created_at\n45292')[1][0]).toMatch(/^20(23-12-31|24-01-01) \d\d:00:00\.000$/);
  });

  it('conserva las fórmulas y los textos de Excel como texto', () => {
    expect(parseCsv('a,b,c\n=A1+B1,="0012",TRUE')[1]).toEqual(['=A1+B1', '0012', true]);
  });

  it('un archivo vacío no tiene filas', () => expect(readCsvTable('')).toEqual([]));
});
