import { renderAgentMarkdown } from './agent-markdown';
import { renderMermaidDiagrams, repairMermaid } from './mermaid-diagrams';

describe('Diagramas del agente', () => {
  let root: HTMLElement;
  beforeEach(() => { root = document.createElement('div'); document.body.appendChild(root); });
  afterEach(() => root.remove());

  it('el markdown deja el bloque mermaid listo para dibujar y escapa su contenido', () => {
    const html = renderAgentMarkdown('Flujo:\n```mermaid\nflowchart TD\n  A["<b>Excel</b>"] --> B["API"]\n```');
    expect(html).toContain('class="md-diagram"');
    expect(html).toContain('&lt;b&gt;Excel&lt;/b&gt;');
    expect(html).not.toContain('<b>Excel</b>');
  });

  it('dibuja un flowchart y un sequenceDiagram como SVG y conserva el código', async () => {
    root.innerHTML = renderAgentMarkdown([
      '```mermaid',
      'flowchart TD',
      '  A["Usuario carga el Excel"] --> B["POST /commission_change/create"]',
      '  B --> C{"¿Producto con comisión?"}',
      '  C -->|"sí"| D["tbl_maintenance_commission_change"]',
      '  C -->|"no"| E["Rechazado (no verificado)"]',
      '```',
      '```mermaid',
      'sequenceDiagram',
      '  participant F as Front Angular',
      '  participant S as ms_maintenance',
      '  F->>S: POST /commission_change/create',
      '  S-->>F: 200 OK',
      '```',
    ].join('\n'));
    const drawn = await renderMermaidDiagrams(root);
    expect(drawn).toBe(2);
    expect(root.querySelectorAll('.md-diagram-svg svg').length).toBe(2);
    expect(root.querySelector('.md-diagram-code summary')!.textContent).toContain('Ver código');
    expect(root.querySelector('.md-diagram-code')!.textContent).toContain('flowchart TD');
    expect(root.textContent).toContain('tbl_maintenance_commission_change');

    // "Ampliar" abre el diagrama a pantalla completa y Esc lo cierra.
    (root.querySelector('.md-diagram-expand') as HTMLButtonElement).click();
    expect(document.querySelector('.hu-diagram-viewer svg')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(document.querySelector('.hu-diagram-viewer')).toBeNull();
  });

  it('repara etiquetas sin comillas (paréntesis, llaves, comillas internas) como las que escribió el agente', async () => {
    const broken = [
      'flowchart TD',
      '    A[Archivo Excel subido] --> B[WorkbookFactory.create hoja 0<br/>CommissionChangeFile:190-194]',
      '    D4 --> D5{cumple ^\\d+(,\\d{1,2})?$? :104-112}',
      '    D5 -- no --> E6[ERROR_FORMAT_NUMERIC]',
      '    H --> H1[(tbl_foreign_currency_invoice<br/>tbl_products_modalities)]',
      '    I1 --> R1[Mensaje CA-01<br/>"El archivo contiene facturas relacionas a<br/>productos que no generan comisiones"]',
      '    I2 --> I3{rate.compareTo(firstRate)==0<br/>mismo financingRequestId? :108-114}',
      '    P -- sí --> Q[tbl_maintenance.state = REJECTED "Rechazado"]',
      '    S[PENDING_VALIDATIONS<br/>pasa al flujo de aprobación (no verificado)] --> T{¿Fin?}',
    ].join('\n');
    const repaired = repairMermaid(broken);
    expect(repaired).toContain('D5{"cumple ^\\d+(,\\d{1,2})?$? :104-112"}');
    expect(repaired).toContain('H1[("tbl_foreign_currency_invoice<br/>tbl_products_modalities")]');
    expect(repaired).toContain("REJECTED 'Rechazado'");
    expect(repaired).toContain('T{"¿Fin?"}');

    root.innerHTML = renderAgentMarkdown('```mermaid\n' + broken + '\n```');
    expect(await renderMermaidDiagrams(root)).toBe(1);
    expect(root.querySelector('.md-diagram-svg svg')).not.toBeNull();
    // El código que se muestra es el original del agente.
    expect(root.querySelector('.md-diagram-code')!.textContent).toContain('A[Archivo Excel subido]');
  });

  it('si el código no es válido deja el código y un aviso', async () => {
    root.innerHTML = renderAgentMarkdown('```mermaid\nflowchart TD\n  A[[[ --> \n```');
    const drawn = await renderMermaidDiagrams(root);
    expect(drawn).toBe(0);
    expect(root.querySelector('.md-diagram')!.getAttribute('data-state')).toBe('error');
    expect(root.querySelector('.md-diagram-error')!.textContent).toContain('No se pudo dibujar');
    expect(root.querySelector('.md-diagram-source')!.textContent).toContain('flowchart TD');
  });

  it('no dibuja el borrador en vivo ni repite los ya dibujados', async () => {
    root.innerHTML = `<div class="run-draft">${renderAgentMarkdown('```mermaid\nflowchart TD\n  A --> B\n```')}</div>`;
    expect(await renderMermaidDiagrams(root)).toBe(0);
    expect(root.querySelector('.md-diagram')!.hasAttribute('data-state')).toBeFalse();
  });
});
