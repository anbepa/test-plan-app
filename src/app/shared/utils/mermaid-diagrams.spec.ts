import { renderAgentMarkdown } from './agent-markdown';
import { exportableSvg, openDiagramViewer } from './diagram-viewer';
import { applyPalette, renderMermaidDiagrams, repairMermaid } from './mermaid-diagrams';

describe('Diagramas del agente', () => {
  let root: HTMLElement;
  beforeEach(() => {
    root = document.createElement('div');
    document.body.appendChild(root);
  });
  afterEach(() => root.remove());

  it('el markdown deja el bloque mermaid listo para dibujar y escapa su contenido', () => {
    const html = renderAgentMarkdown('Flujo:\n```mermaid\nflowchart TD\n  A["<b>Excel</b>"] --> B["API"]\n```');
    expect(html).toContain('class="md-diagram"');
    expect(html).toContain('&lt;b&gt;Excel&lt;/b&gt;');
    expect(html).not.toContain('<b>Excel</b>');
  });

  it('dibuja un flowchart y un sequenceDiagram como SVG y conserva el código', async () => {
    root.innerHTML = renderAgentMarkdown(
      [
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
      ].join('\n'),
    );
    const drawn = await renderMermaidDiagrams(root);
    expect(drawn).toBe(2);
    expect(root.querySelectorAll('.md-diagram-svg svg').length).toBe(2);
    expect(root.querySelector('.md-diagram-code summary')!.textContent).toContain('Ver código');
    expect(root.querySelector('.md-diagram-code')!.textContent).toContain('flowchart TD');
    expect(root.textContent).toContain('tbl_maintenance_commission_change');

    // "Ampliar" abre el diagrama a pantalla completa y Esc lo cierra.
    (root.querySelector('.md-diagram-open') as HTMLButtonElement).click();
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

  it('agrega los colores de :::ok, :::err, :::db solo a los flowchart que los usan', () => {
    const code = 'flowchart LR\n  A["x"]:::ok --> B["y"]:::err\n  class C db';
    const out = applyPalette(code);
    expect(out).toContain('classDef ok ');
    expect(out).toContain('classDef err ');
    expect(out).toContain('classDef db ');
    expect(out).not.toContain('classDef warn');
    expect(applyPalette('sequenceDiagram\n  A->>B: hola')).toBe('sequenceDiagram\n  A->>B: hola');
    expect(applyPalette('flowchart TD\n  A["x"]')).toBe('flowchart TD\n  A["x"]');
  });

  it('dibuja el lenguaje visual del agente (subgraph, cilindros, colores, <br/>, alt) con botones de descarga', async () => {
    root.innerHTML = renderAgentMarkdown(
      [
        '### Mapa E2E',
        '```mermaid',
        'flowchart TD',
        '  U["Pantalla carga<br/>archivo Excel"]:::ui --> S1',
        '  subgraph S1["ms_maintenance"]',
        '    V1{"¿NIT existe?<br/>tbl_cliente.nit"}',
        '  end',
        '  T1[("tbl_cliente")]:::db',
        '  V1 -.->|"lee"| T1',
        '  V1 -->|"sí · CP1"| OK["Creado<br/>estado = PENDIENTE"]:::ok',
        '  V1 -->|"no"| E1["Rechazado<br/>msg: NIT no existe"]:::err',
        '  OK ==>|"INSERT"| T2[("tbl_solicitud")]:::db',
        '  E1 -.-> W["Job de reproceso (no verificado)"]:::warn',
        '```',
        '```mermaid',
        'sequenceDiagram',
        '  autonumber',
        '  participant F as Pantalla',
        '  participant DB as BD',
        '  F->>DB: SELECT tbl_cliente (nit, estado)',
        '  alt NIT existe',
        '    F->>DB: INSERT tbl_solicitud (nit, valor)',
        '    Note over DB: estado = PENDIENTE',
        '  else NIT no existe',
        '    DB-->>F: error NIT no existe',
        '  end',
        '```',
        '### Fuentes',
        '- V1 → repo/src/Validador.java:42',
      ].join('\n'),
    );
    expect(await renderMermaidDiagrams(root, 'diagrama-hu-81#04')).toBe(2);
    expect(root.querySelectorAll('[data-state="error"]').length).toBe(0);
    expect(root.querySelectorAll('.md-diagram-png').length).toBe(2);
    expect(root.querySelectorAll('.md-diagram-svg-download').length).toBe(2);
    const sources = root.querySelector('details.md-sources')!;
    expect(sources.querySelector('summary')!.textContent).toBe('Fuentes');
    expect(sources.textContent).toContain('Validador.java:42');
    expect(sources.hasAttribute('open')).toBeFalse();

    // Los dos (flowchart y secuencia) deben poder convertirse en PNG.
    for (const figure of Array.from(root.querySelectorAll('.md-diagram-svg'))) {
      const exported = exportableSvg(figure.innerHTML);
      expect(new DOMParser().parseFromString(exported.markup, 'image/svg+xml').querySelector('parsererror')).toBeNull();
      expect(exported.width).toBeGreaterThan(100);
      expect(exported.markup).toContain('xmlns="http://www.w3.org/2000/svg"');
      expect(exported.markup).not.toMatch(/font-family:\s*inherit/);
      // Se puede convertir en imagen (paso previo al PNG).
      const image = new Image();
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error('svg no carga como imagen'));
        image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(exported.markup)}`;
      });
      const canvas = document.createElement('canvas');
      canvas.width = exported.width;
      canvas.height = exported.height;
      canvas.getContext('2d')!.drawImage(image, 0, 0);
      expect(canvas.toDataURL('image/png').length).toBeGreaterThan(1000);
    }
  });

  it('acepta color en un subgraph (subgraph X[...]:::ui) pasándolo a "class X ui"', async () => {
    const code =
      'flowchart TD\n  subgraph FD["Front (no verificado)"]:::ui\n    FE["form.component.ts"]:::ui\n  end\n  FE --> B["API"]';
    const fixed = applyPalette(code);
    expect(fixed).toContain('  subgraph FD["Front (no verificado)"]\n');
    expect(fixed).toContain('class FD ui');
    expect(fixed).toContain('classDef ui ');
    root.innerHTML = renderAgentMarkdown('```mermaid\n' + code + '\n```');
    expect(await renderMermaidDiagrams(root)).toBe(1);
  });

  it('dibuja un sequenceDiagram real del agente con ";" dentro de una nota', async () => {
    const code =
      'sequenceDiagram\n  autonumber\n  participant P as Pantalla\n  participant H as CommissionChangeHandler\n  participant XL as CommissionChangeFile\n  participant UC as CreateCommissionChangeUseCase\n  participant V as ValidateInvoiceCountsUseCase\n  participant DB as BD schsaf\n\n  P->>H: POST multipart con los parts file y request\n  H->>XL: validateFileRows bytes del excel\n  XL->>XL: hoja 0, solo filas con rowNum mayor a 9, col 2 debe ser ME, col 11 contra regex de coma y max 2 decimales, sin datos en las demas columnas 0 a 11\n  alt formato invalido\n    XL-->>P: ExcelException EMPTY_FILE, DUPLICATE_INVOICE_COMMISSION, ERROR_FORMAT_NUMERIC, PRODUCT_NOT_ME, FILE_LOAD_ERROR o FILE_NOT_PROPERLY_COMPLETED\n  else filas validas\n    XL-->>H: lista de CommissionChangeModel factura, NIT, porcentaje\n    H->>UC: prepareCommissionChange con el archivo y el Maintenance del request\n    UC->>V: validateTotalInvoicesForDisbursement\n    V->>DB: SELECT con CTE sobre tbl_foreign_currency_invoice x3, INNER JOIN tbl_financing_request_header y tbl_products_modalities\n    DB-->>V: invoice_number, financing_request_id, uploaded_invoice_count, total_invoice_count, acronym_product\n    alt alguna factura no esta en BD\n      V-->>P: MaintenanceException ERROR_MESSAGE_INVOICE_COUNT, rollback sin INSERT\n    else algun acronym fuera de DFFCS IMFSC IMFSR\n      V-->>P: MaintenanceException PRODUCT_NOT_GENERATE_COMMISSION, rollback sin INSERT\n    else uploaded no es igual a total del radicado\n      V-->>P: MaintenanceException ERROR_MESSAGE_INVOICE_COUNT, rollback sin INSERT\n    else porcentajes distintos en un mismo financing_request_id\n      V-->>P: MaintenanceException COMMISSION_RATE_MUST_MATCH, rollback sin INSERT\n    else todo valido\n      UC->>DB: SELECT de CxC y cliente, tbl_foreign_currency_invoice JOIN tbl_receivable JOIN tbl_client con description LIKE %Comisión%\n      Note over DB: receivable.state debe ser CREATED o la fila queda invalida\n      UC->>DB: INSERT tbl_maintenance\n      Note over DB: state = PENDING_VALIDATIONS, table_reference = MAINTENANCE_COMMISSION_CHANGE, is_massive = true, executer_user del token\n      UC->>DB: INSERT en bloque en tbl_maintenance_commission_change\n      Note over DB: una fila por factura, isValid true y process_state CREATED si pasa; WRONG_VALIDATED e isValid false si NIT, CxC o estado no cuadran\n      UC->>DB: save con el estado final del tbl_maintenance\n      UC-->>P: HTTP 200 con el Maintenance\n    end\n  end';
    root.innerHTML = renderAgentMarkdown('```mermaid\n' + code + '\n```');
    expect(await renderMermaidDiagrams(root)).toBe(1);
    expect(root.querySelector('.md-diagram')!.getAttribute('data-state')).toBe('done');
  });

  it('parte los nombres largos de los participantes por palabras y deja iguales los cortos', () => {
    const code = [
      'sequenceDiagram',
      '  participant F as Pantalla de consulta',
      '  participant C as CreateSpecialMaintenanceAnnulmentUseCase',
      '  participant MaintenanceSpecialHandler',
      '  C->>F: handleAnnulment(info)',
    ].join('\n');
    const lines = applyPalette(code).split('\n');
    expect(lines[1]).toBe('  participant F as Pantalla de<br/>consulta');
    expect(lines[2]).toBe('  participant C as CreateSpecial<br/>Maintenance<br/>AnnulmentUseCase');
    expect(lines[3]).toBe('  participant MaintenanceSpecialHandler as MaintenanceSpecial<br/>Handler');
    expect(lines[4]).toBe('  C->>F: handleAnnulment (info)');
  });

  it('reparte por sus partes el nombre largo de un mensaje o una nota, sin cortarlo con un guion', () => {
    const lines = applyPalette(
      [
        'sequenceDiagram',
        '  A->>B: valida con validateApprovedStatusMaintenance el estado',
        '  Note over B: state = STATUS_PROCESS_ANNULMENT',
        '  B-->>A: mensaje corto que Mermaid ya reparte solo',
        '  alt caso: errorDeValidacionDelMantenimientoEspecial',
      ].join('\n'),
    ).split('\n');
    expect(lines[1]).toBe('  A->>B: valida con<br/>validateApprovedStatus<br/>Maintenance el estado');
    expect(lines[2]).toBe('  Note over B: state =<br/>STATUS_PROCESS_<br/>ANNULMENT');
    expect(lines[3]).toBe('  B-->>A: mensaje corto que Mermaid ya reparte solo');
    expect(lines[4]).toBe('  alt caso: errorDeValidacionDelMantenimientoEspecial');
  });

  it('un mensaje largo ocupa varias líneas y el dibujo no se encoge hasta que no se lea', async () => {
    const root = document.createElement('div');
    const fields = 'tbl_maintenance con state, user_applied, case_number, payment_application_id y updated_at';
    root.innerHTML = renderAgentMarkdown(
      ['```mermaid', 'sequenceDiagram', '  A->>B: INSERT ' + fields, '  B-->>A: UPDATE ' + fields, '```'].join('\n'),
    );
    document.body.appendChild(root);
    await renderMermaidDiagrams(root);
    const svg = root.querySelector('.md-diagram-svg svg') as SVGSVGElement;
    const width = Number(svg.getAttribute('viewBox')!.split(' ')[2]);
    expect(width).toBeLessThan(600);
    expect(parseFloat(svg.style.minWidth)).toBeCloseTo((width * 10) / 14, -1);
    root.remove();
  });

  it('una fila larga de cajas se dibuja en vertical para que quepa', async () => {
    const boxes = Array.from({ length: 10 }, (_, i) => `  R["Planes"] --> A${i}["HU número ${i}<br/>12 escenarios"]`);
    const code = ['flowchart TD', ...boxes].join('\n');
    root.innerHTML = renderAgentMarkdown('```mermaid\n' + code + '\n```');
    await renderMermaidDiagrams(root);
    const [, , width, height] = root.querySelector('svg')!.getAttribute('viewBox')!.split(' ').map(Number);
    expect(height).toBeGreaterThan(width);
    expect(root.querySelector('.md-diagram-source')!.textContent).toContain('flowchart TD');
  });

  it('ampliado abre ajustado a la ventana y se acerca, aleja y ajusta con los botones', () => {
    openDiagramViewer('<svg viewBox="0 0 4000 800"></svg>');
    const viewer = document.querySelector('.hu-diagram-viewer')!;
    const width = () => parseFloat(viewer.querySelector<SVGSVGElement>('.hu-diagram-content svg')!.style.width);
    const press = (name: string) => viewer.querySelector<HTMLButtonElement>('.md-diagram-' + name)!.click();
    const start = width();
    expect(start).toBeLessThan(4000);
    press('zoom-in');
    expect(width()).toBeGreaterThan(start);
    press('zoom-out');
    press('zoom-out');
    expect(width()).toBeLessThan(start);
    press('fit');
    expect(width()).toBe(start);
    press('close');
    expect(document.querySelector('.hu-diagram-viewer')).toBeNull();
  });
});
