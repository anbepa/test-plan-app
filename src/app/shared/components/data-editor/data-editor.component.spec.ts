import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DataEditorComponent } from './data-editor.component';

describe('DataEditorComponent', () => {
  let fixture: ComponentFixture<DataEditorComponent>;
  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const cells = (): HTMLInputElement[] => Array.from(host().querySelectorAll('input.cell-editor-input'));

  async function open(data: unknown[][], rowColors?: string[]): Promise<void> {
    fixture = TestBed.createComponent(DataEditorComponent);
    fixture.componentRef.setInput('data', data);
    fixture.componentRef.setInput('rowColors', rowColors);
    host().style.height = '400px';
    fixture.detectChanges();
    await fixture.whenStable();
  }

  it('edita una copia, pinta filas y guarda todo junto', async () => {
    const original = [
      ['Nombre', 'Saldo'],
      ['Ana', 1200],
    ];
    await open(original);
    expect(cells().map((cell) => cell.value)).toEqual(['Nombre', 'Saldo', 'Ana', '1200']);
    // Los números van a la derecha, menos en el encabezado.
    expect(cells().map((cell) => cell.classList.contains('input-numeric'))).toEqual([false, false, false, true]);
    cells()[2].value = 'Luz';
    cells()[2].dispatchEvent(new Event('input'));
    host().querySelectorAll<HTMLElement>('.swatch-btn')[3].click();
    host().querySelectorAll<HTMLElement>('.paint-strip')[1].click();
    const saved = jasmine.createSpy('save');
    fixture.componentInstance.save.subscribe(saved);
    host().querySelector<HTMLElement>('[data-testid="data-btn-save"]')!.click();
    expect(saved).toHaveBeenCalledOnceWith({
      data: [
        ['Nombre', 'Saldo'],
        ['Luz', 1200],
      ],
      hasHeader: true,
      rowColors: ['transparent', '#dcfce7'],
    });
    expect(original[1][0]).toBe('Ana');
  });

  it('muestra el formato del Excel: colores, letra, anchos y celdas combinadas', async () => {
    fixture = TestBed.createComponent(DataEditorComponent);
    fixture.componentRef.setInput('data', [
      ['Reporte', ''],
      ['Aprobada', '10'],
      ['', '20'],
    ]);
    fixture.componentRef.setInput('hasHeader', false);
    fixture.componentRef.setInput('tableFormat', {
      columnWidths: [200, 90],
      styles: [{}, { fill: '#1F4E78', color: '#FFFFFF', bold: true, align: 'center' }],
      cells: [
        [1, 1],
        [0, 0],
        [0, 0],
      ],
      merges: [
        { row: 0, column: 0, rows: 1, columns: 2 },
        { row: 1, column: 0, rows: 2, columns: 1 },
      ],
    });
    fixture.detectChanges();
    await fixture.whenStable();
    // La celda combinada cuenta una vez, y la de abajo de «Aprobada» no se puede editar.
    expect(cells().map((cell) => cell.value)).toEqual(['Reporte', 'Aprobada', '10', '20']);
    const title = cells()[0].closest('td')!;
    expect(title.colSpan).toBe(2);
    expect(title.style.backgroundColor).toBe('rgb(31, 78, 120)');
    expect([cells()[0].style.color, cells()[0].style.fontWeight, cells()[0].style.textAlign]).toEqual([
      'rgb(255, 255, 255)',
      '700',
      'center',
    ]);
    expect([...host().querySelectorAll('col')].map((col) => col.style.width)).toEqual(['', '200px', '90px']);
    // El color que pinta el usuario manda sobre el del Excel.
    host().querySelectorAll<HTMLElement>('.paint-strip')[0].click();
    fixture.detectChanges();
    expect(cells()[0].closest('td')!.style.backgroundColor).toBe('');
    expect(cells()[0].closest('tr')!.style.backgroundColor).toBe('rgb(254, 240, 138)');
  });

  it('de un archivo largo solo pinta lo visible y lo cambia al desplazarse', async () => {
    const data = Array.from({ length: 5000 }, (_, i) => [`fila ${i}`]);
    await open(
      data,
      data.map((_, i) => (i === 3000 ? '#fee2e2' : 'transparent')),
    );
    expect(cells().length).toBeLessThan(100);
    const viewport = host().querySelector<HTMLElement>('.editor-viewport')!;
    viewport.scrollTop = 3000 * 32;
    viewport.dispatchEvent(new Event('scroll'));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(cells()[0].value).toBe('fila 2990');
    expect(host().querySelectorAll<HTMLElement>('tr')[10].style.backgroundColor).toBe('rgb(254, 226, 226)');
  });
});
