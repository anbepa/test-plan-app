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
