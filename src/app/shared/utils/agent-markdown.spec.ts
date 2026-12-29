import { renderAgentMarkdown } from './agent-markdown';

describe('renderAgentMarkdown · tablas', () => {
  it('dibuja una tabla con encabezado, filas, formato en celdas y alineación', () => {
    const html = renderAgentMarkdown(
      [
        'Resumen:',
        '| Paso | Fuente | Tabla |',
        '|---|:---:|---:|',
        '| Carga del Excel | `CommissionChangeFile.java:41` | — |',
        '| Validación **producto** | `Repo.java:42` | `tbl_products_modalities` |',
        'Fin.',
      ].join('\n'),
    );
    const root = document.createElement('div');
    root.innerHTML = html;
    const table = root.querySelector('table.md-table')!;
    expect(table).not.toBeNull();
    expect(Array.from(table.querySelectorAll('th')).map((th) => th.textContent)).toEqual(['Paso', 'Fuente', 'Tabla']);
    expect(table.querySelectorAll('tbody tr').length).toBe(2);
    expect(table.querySelector('tbody tr:nth-child(2) td strong')!.textContent).toBe('producto');
    expect(table.querySelector('tbody td code')!.textContent).toBe('CommissionChangeFile.java:41');
    expect(table.querySelector('th:nth-child(2)')!.className).toBe('md-align-center');
    expect(root.textContent).toContain('Fin.');
    expect(root.textContent).not.toContain('|---|');
  });

  it('respeta | dentro de código y celdas faltantes; escapa HTML', () => {
    const html = renderAgentMarkdown(
      '| Condición | Nota |\n|---|---|\n| `a || b` | <script>x</script> |\n| solo una |',
    );
    const root = document.createElement('div');
    root.innerHTML = html;
    const rows = root.querySelectorAll('tbody tr');
    expect(rows[0].querySelector('code')!.textContent).toBe('a || b');
    expect(root.querySelector('script')).toBeNull();
    expect(rows[1].querySelectorAll('td').length).toBe(2);
  });

  it('pone la cursiva sin tocar los asteriscos sueltos', () => {
    const html = renderAgentMarkdown('El runner *Rechazo masivo* corre 2 * 3 y *.java');
    expect(html).toContain('<em>Rechazo masivo</em>');
    expect(html).toContain('2 * 3 y *.java');
  });

  it('una línea con barras sin separador sigue siendo texto, y --- es una línea divisoria', () => {
    const html = renderAgentMarkdown('Usa A | B para elegir\n---\nOtro párrafo');
    expect(html).not.toContain('<table');
    expect(html).toContain('<hr class="md-rule">');
  });
});
