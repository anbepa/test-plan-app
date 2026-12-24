import { Workbook, Worksheet } from 'exceljs';
import JSZip from 'jszip';
import { MAX_ROWS, openExcel } from './excel-table';
import { resolveColor, tinted } from './excel-colors';

describe('openExcel', () => {
  async function save(build: (sheet: Worksheet, workbook: Workbook) => void): Promise<ArrayBuffer> {
    const workbook = new Workbook();
    build(workbook.addWorksheet('Hoja 1'), workbook);
    return (await workbook.xlsx.writeBuffer()) as unknown as ArrayBuffer;
  }
  const read = async (build: Parameters<typeof save>[0]) => (await openExcel(await save(build))).read('Hoja 1');

  beforeEach(() => spyOnProperty(navigator, 'language').and.returnValue('es-CO'));

  it('muestra los valores como Excel: moneda, miles, porcentaje, fechas, ceros a la izquierda y fórmulas', async () => {
    const { data } = await read((sheet) => {
      const put = (address: string, value: unknown, numFmt?: string) => {
        sheet.getCell(address).value = value as never;
        if (numFmt) sheet.getCell(address).numFmt = numFmt;
      };
      put('A1', 1234567.5, '"$" #,##0.00');
      put('B1', 0.125, '0.0%');
      put('C1', new Date(Date.UTC(2026, 11, 24)), 'mm-dd-yy');
      put('D1', new Date(Date.UTC(2026, 11, 24)), 'yyyy-mm-dd');
      put('E1', 42, '00000');
      put('F1', { formula: 'A1*2', result: 10 });
      put('G1', { formula: 'A1*3' });
      put('H1', { richText: [{ text: 'dos ' }, { text: 'estilos', font: { bold: true } }] });
      put('I1', { text: 'enlace', hyperlink: 'https://ejemplo.com' });
    });
    expect(data).toEqual([
      ['$ 1.234.567,50', '12,5%', '24/12/2026', '2026-12-24', '00042', '10', '=A1*3', 'dos estilos', 'enlace'],
    ]);
  });

  it('conserva colores, letra, alineación, anchos y celdas combinadas, sin lo oculto ni lo vacío', async () => {
    const { data, format, isTruncated } = await read((sheet) => {
      sheet.mergeCells('B3:D3');
      const title = sheet.getCell('B3');
      title.value = 'Reporte';
      title.font = { bold: true, italic: true, size: 16, color: { argb: 'FFFFFFFF' } };
      title.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E78' } };
      title.alignment = { horizontal: 'center' };
      sheet.getRow(4).values = [undefined, 'Cliente', 'oculta', 10] as never;
      sheet.getRow(5).values = [undefined, 'fila oculta'] as never;
      sheet.getRow(5).hidden = true;
      sheet.getColumn(3).hidden = true;
      sheet.getColumn(2).width = 20;
    });
    expect(data).toEqual([
      ['Reporte', ''],
      ['Cliente', '10'],
    ]);
    expect(format.merges).toEqual([{ row: 0, column: 0, rows: 1, columns: 2 }]);
    expect(format.columnWidths).toEqual([145, 64]);
    const style = (row: number, column: number) => format.styles[format.cells[row][column]];
    expect(style(0, 0)).toEqual({
      fill: '#1F4E78',
      color: '#FFFFFF',
      bold: true,
      italic: true,
      size: 16,
      align: 'center',
    });
    expect(style(1, 1).align).toBe('right');
    expect(isTruncated).toBeFalse();
  });

  it('dibuja el estilo de "Dar formato como tabla"', async () => {
    const { format } = await read((sheet) => {
      sheet.addTable({
        name: 'T',
        ref: 'A1',
        headerRow: true,
        style: { theme: 'TableStyleMedium2', showRowStripes: true },
        columns: [{ name: 'Código' }],
        rows: [['a'], ['b']],
      });
    });
    const fills = format.cells.map(([index]) => format.styles[index].fill);
    expect(fills[0]).toMatch(/^#/);
    expect(fills[1]).toMatch(/^#/);
    expect(fills[2]).toBeUndefined();
  });

  it('solo ofrece las hojas visibles con datos', async () => {
    const content = await save((sheet, workbook) => {
      sheet.getCell('A1').value = 'x';
      workbook.addWorksheet('Vacía');
      workbook.addWorksheet('Oculta', { state: 'hidden' }).getCell('A1').value = 'y';
    });
    expect((await openExcel(content)).sheets).toEqual(['Hoja 1']);
  });

  it('abre los archivos con gráficos de otros programas, que hacen fallar a ExcelJS', async () => {
    const zip = await JSZip.loadAsync(
      await save((sheet, workbook) => {
        sheet.getCell('A1').value = 'x';
        const pixel =
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
        sheet.addImage(workbook.addImage({ base64: pixel, extension: 'png' }), 'B2:C3');
      }),
    );
    zip.file('xl/drawings/drawing1.xml', '<wsDr xmlns="otro"><oneCellAnchor/></wsDr>');
    const content = await zip.generateAsync({ type: 'arraybuffer' });
    expect((await openExcel(content)).read('Hoja 1').data).toEqual([['x']]);
  });

  it('de un archivo enorme carga hasta el límite y lo informa', async () => {
    const { data, isTruncated } = await read((sheet) => {
      for (let row = 0; row <= MAX_ROWS; row++) sheet.addRow([row]);
    });
    expect([data.length, isTruncated]).toEqual([MAX_ROWS, true]);
  });

  it('resuelve los colores del tema con su tinte y los de la paleta antigua', () => {
    expect(tinted('4472C4', 0.8)).toBe('#DAE3F3');
    expect(tinted('4472C4', -0.5)).toBe('#223962');
    expect(resolveColor({ theme: 1 }, ['FFFFFF', '000000'])).toBe('#000000');
    expect(resolveColor({ indexed: 10 }, [])).toBe('#FF0000');
    expect(resolveColor({ indexed: 64 }, [])).toBeUndefined();
  });
});
