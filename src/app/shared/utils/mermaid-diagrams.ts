/**
 * Dibuja los bloques ```mermaid de las respuestas del agente (div.md-diagram con el código dentro).
 * La librería se carga solo la primera vez que aparece un diagrama. Si el código no es válido,
 * queda el código visible con un aviso, para que el QA pueda copiarlo o pedir que lo corrija.
 */
type MermaidApi = (typeof import('mermaid'))['default'];

let mermaidLoader: Promise<MermaidApi> | null = null;
let counter = 0;
let downloads = 0;

function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidLoader) {
    mermaidLoader = import('mermaid')
      .then((module) => {
        const mermaid = module.default;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: 'neutral',
          fontFamily: 'inherit',
          // Etiquetas en SVG puro (sin HTML embebido): así el diagrama también se exporta a PNG.
          htmlLabels: false,
          // Tamaño real en el visor ampliado; en el panel el CSS lo encoge al ancho del chat.
          flowchart: { htmlLabels: false, useMaxWidth: false, wrappingWidth: 260 },
          sequence: { useMaxWidth: false },
        });
        return mermaid;
      })
      .catch((error) => {
        mermaidLoader = null;
        throw error;
      });
  }
  return mermaidLoader;
}

/** Dibuja los diagramas pendientes dentro de root. Devuelve cuántos dibujó. */
export async function renderMermaidDiagrams(
  root: HTMLElement | null | undefined,
  fileBase = 'diagrama',
): Promise<number> {
  if (!root) return 0;
  const pending = Array.from(root.querySelectorAll<HTMLElement>('.md-diagram:not([data-state])'))
    // El borrador en vivo cambia a cada instante: se dibuja cuando la respuesta termina.
    .filter((el) => !el.closest('.run-draft'));
  if (!pending.length) return 0;
  pending.forEach((el) => el.setAttribute('data-state', 'loading'));

  let mermaid: MermaidApi;
  try {
    mermaid = await loadMermaid();
  } catch {
    pending.forEach((el) => markFailed(el, 'No se pudo cargar el dibujo del diagrama.'));
    return 0;
  }

  let drawn = 0;
  for (const el of pending) {
    const source = el.querySelector('.md-diagram-source');
    const code = (source?.textContent || '').trim();
    const id = `hu-agent-diagram-${++counter}`;
    try {
      // El modelo a veces deja etiquetas sin comillas con paréntesis o llaves: se reparan y se reintenta.
      let drawable = applyPalette(code);
      try {
        await mermaid.parse(drawable);
      } catch (error) {
        const repaired = applyPalette(repairMermaid(code));
        if (repaired === drawable) throw error;
        await mermaid.parse(repaired);
        drawable = repaired;
      }
      const { svg } = await mermaid.render(id, drawable);
      const fileName = `${fileBase.replace(/[^\w.-]+/g, '-')}-${++downloads}`;
      const figure = document.createElement('div');
      figure.className = 'md-diagram-svg';
      figure.innerHTML = svg;
      // En el panel se ve completo y encogido; clic (o "Ampliar") lo abre a tamaño real.
      figure.title = 'Clic para ampliar';
      figure.addEventListener('click', () => openDiagramViewer(svg, fileName));
      const toolbar = diagramToolbar(svg, fileName, () => openDiagramViewer(svg, fileName));
      const details = document.createElement('details');
      details.className = 'md-diagram-code';
      const summary = document.createElement('summary');
      summary.textContent = 'Ver código del diagrama';
      details.appendChild(summary);
      if (source) details.appendChild(source);
      el.replaceChildren(toolbar, figure, details);
      el.setAttribute('data-state', 'done');
      drawn++;
    } catch {
      document.getElementById(id)?.remove();
      document.getElementById(`d${id}`)?.remove();
      markFailed(
        el,
        'No se pudo dibujar el diagrama (el código tiene un error). Puedes copiarlo en mermaid.live o pedirle al agente que lo corrija.',
      );
    }
  }
  return drawn;
}

/**
 * Pone entre comillas las etiquetas de nodos de un flowchart que vienen sin ellas (A[texto (x)], B{¿a? {1,2}},
 * C[(tabla)]), que es lo que más rompe la sintaxis. Las comillas internas pasan a simples.
 */
export function repairMermaid(code: string): string {
  if (!/^\s*(flowchart|graph)\b/i.test(code)) return code;
  const quote = (text: string) => `"${text.replace(/"/g, "'").trim()}"`;
  return code
    .split('\n')
    .map((line) => {
      let out = line.replace(/(?<=^\s*|[>|&]\s*)(\w+)\[\((?!")(.*?)\)\]/g, (_m, id, text) => `${id}[(${quote(text)})]`);
      for (const [open, close] of [
        ['[', ']'],
        ['{', '}'],
      ] as const) {
        const o = open === '[' ? '\\[' : '\\{';
        const c = close === ']' ? '\\]' : '\\}';
        // Solo cuentan los nodos: id al inicio de la línea o después de una flecha, |texto| o &.
        const node = '(?<=^\\s*|[>|&]\\s*)(\\w+)';
        const openers = out.match(new RegExp(`${node}${o}(?!["(])`, 'g')) || [];
        if (!openers.length) continue;
        // Un solo nodo de ese tipo en la línea: la etiqueta llega hasta el último cierre (admite {1,2} o [x] dentro).
        const pattern =
          openers.length === 1
            ? new RegExp(`${node}${o}(?!["(])(.*)${c}`)
            : new RegExp(`${node}${o}(?!["(])([^${close === ']' ? '\\]' : '}'}\\n]*)${c}`, 'g');
        out = out.replace(pattern, (_m, id, text) => `${id}${open}${quote(text)}${close}`);
      }
      return out;
    })
    .join('\n');
}

function markFailed(el: HTMLElement, message: string): void {
  el.setAttribute('data-state', 'error');
  if (el.querySelector('.md-diagram-error')) return;
  const note = document.createElement('p');
  note.className = 'md-diagram-error';
  note.textContent = message;
  el.prepend(note);
}

/** Muestra el diagrama a pantalla completa, a tamaño real y con scroll. Se cierra con Esc, la X o el fondo. */
export function openDiagramViewer(svg: string, fileName = 'diagrama'): void {
  document.querySelector('.hu-diagram-viewer')?.remove();
  const overlay = document.createElement('div');
  overlay.className = 'hu-diagram-viewer';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-label', 'Diagrama ampliado');
  Object.assign(overlay.style, {
    position: 'fixed',
    inset: '0',
    zIndex: '1200',
    background: 'rgba(0,0,0,.55)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '16px',
  });
  const panel = document.createElement('div');
  Object.assign(panel.style, {
    position: 'relative',
    background: '#fff',
    borderRadius: '14px',
    width: '100%',
    maxWidth: '1400px',
    height: '100%',
    maxHeight: 'calc(100dvh - 32px)',
    overflow: 'auto',
    padding: '44px 16px 16px',
    boxSizing: 'border-box',
  });
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '✕';
  close.setAttribute('aria-label', 'Cerrar');
  Object.assign(close.style, {
    position: 'sticky',
    top: '0',
    float: 'right',
    marginTop: '-36px',
    width: '32px',
    height: '32px',
    borderRadius: '50%',
    border: '1px solid #d2d2d7',
    background: '#fff',
    cursor: 'pointer',
    fontSize: '14px',
    boxShadow: 'none',
    minHeight: '0',
  });
  const content = document.createElement('div');
  content.innerHTML = svg;
  const svgEl = content.querySelector('svg');
  if (svgEl) Object.assign(svgEl.style, { maxWidth: 'none', height: 'auto', display: 'block', margin: '0 auto' });
  const actions = diagramToolbar(svg, fileName);
  Object.assign(actions.style, {
    position: 'sticky',
    top: '0',
    float: 'left',
    marginTop: '-36px',
    gap: '6px',
    display: 'flex',
  });
  panel.append(close, actions, content);
  overlay.appendChild(panel);
  const dismiss = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') dismiss();
  };
  close.addEventListener('click', dismiss);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) dismiss();
  });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(overlay);
  close.focus();
}

/**
 * Colores fijos para los nodos que el agente marca con :::ok, :::err, :::db, :::warn o :::ui
 * (o "class A,B ok"). Se agregan solos para que el modelo no tenga que escribir los estilos.
 */
const PALETTE: Record<string, string> = {
  ok: 'fill:#e7f6ec,stroke:#2e7d32,color:#1b5e20',
  err: 'fill:#fdecea,stroke:#c62828,color:#8e1b1b',
  db: 'fill:#e8f1fd,stroke:#1565c0,color:#0d3c78',
  warn: 'fill:#fff6db,stroke:#c99400,color:#6b4f00',
  ui: 'fill:#f3edfd,stroke:#6a3fc1,color:#3d2275',
};

export function applyPalette(code: string): string {
  if (/^\s*sequenceDiagram\b/.test(code)) return sanitizeSequence(code);
  if (!/^\s*(flowchart|graph)\b/i.test(code)) return code;
  // "subgraph X[...]:::ui" no es válido en Mermaid: el color va en una línea "class X ui".
  const subgraphClasses: string[] = [];
  code = code.replace(/^(\s*subgraph\s+(\w+)(?:\s*\[.*\])?)\s*:::(\w+)\s*$/gm, (_m, head, id, name) => {
    subgraphClasses.push(`  class ${id} ${name}`);
    return head;
  });
  if (subgraphClasses.length) code = `${code.replace(/\s+$/, '')}\n${subgraphClasses.join('\n')}`;
  const missing = Object.keys(PALETTE).filter(
    (name) =>
      new RegExp(`:::${name}\\b|^\\s*class\\s+[\\w,]+\\s+${name}\\s*;?\\s*$`, 'm').test(code) &&
      !new RegExp(`^\\s*classDef\\s+${name}\\b`, 'm').test(code),
  );
  if (!missing.length) return code;
  return `${code.replace(/\s+$/, '')}\n${missing.map((name) => `  classDef ${name} ${PALETTE[name]}`).join('\n')}`;
}

/**
 * En sequenceDiagram el ";" corta la línea y "#" abre una entidad: dentro de mensajes y notas
 * se cambian por "," y "nro.", que es lo que el agente quería decir.
 */
export function sanitizeSequence(code: string): string {
  return code
    .split('\n')
    .map((line) => {
      const colon = line.indexOf(':');
      if (colon < 0 || /^\s*(participant|actor|autonumber|%%)/.test(line)) return line;
      const text = line
        .slice(colon + 1)
        .replace(/;/g, ',')
        .replace(/#(?=\w)/g, 'nro. ')
        .replace(/#/g, '');
      return line.slice(0, colon + 1) + text;
    })
    .join('\n');
}

/** Botones "PNG", "SVG" y (opcional) "Ampliar" de un diagrama. */
function diagramToolbar(svg: string, fileName: string, onExpand?: () => void): HTMLDivElement {
  const toolbar = document.createElement('div');
  toolbar.className = 'md-diagram-toolbar';
  const button = (label: string, title: string, action: () => void, extra = '') => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `md-diagram-expand ${extra}`.trim();
    el.textContent = label;
    el.title = title;
    Object.assign(el.style, {
      border: '1px solid #d2d2d7',
      background: '#fff',
      color: '#0071e3',
      borderRadius: '999px',
      padding: '.2rem .7rem',
      fontSize: '.76rem',
      cursor: 'pointer',
      boxShadow: 'none',
      minHeight: '0',
    });
    el.addEventListener('click', (event) => {
      event.stopPropagation();
      action();
    });
    toolbar.appendChild(el);
  };
  button(
    '⬇ PNG',
    'Descargar como imagen PNG',
    () => {
      void downloadDiagramPng(svg, fileName);
    },
    'md-diagram-png',
  );
  button(
    '⬇ SVG',
    'Descargar como SVG (se puede ampliar sin perder calidad)',
    () => downloadDiagramSvg(svg, fileName),
    'md-diagram-svg-download',
  );
  if (onExpand) button('Ampliar', 'Ver a pantalla completa', onExpand, 'md-diagram-open');
  return toolbar;
}

// Sin comillas dobles: el reemplazo también cae dentro de atributos style="…".
const EXPORT_FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/** SVG listo para guardarse solo: con xmlns, fuente explícita (no "inherit") y fondo blanco. */
export function exportableSvg(svg: string): { markup: string; width: number; height: number } {
  // Se lee como HTML (tolera <br> sin cerrar) y se serializa como XML válido.
  const holder = document.createElement('div');
  holder.innerHTML = svg;
  const el = holder.querySelector('svg') as SVGSVGElement;
  const doc = document;
  el.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  const box = (el.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  const width = Math.ceil(box[2] || parseFloat(el.getAttribute('width') || '') || 800);
  const height = Math.ceil(box[3] || parseFloat(el.getAttribute('height') || '') || 600);
  el.setAttribute('width', String(width));
  el.setAttribute('height', String(height));
  el.removeAttribute('style');
  const background = doc.createElementNS('http://www.w3.org/2000/svg', 'rect');
  background.setAttribute('x', String(box.length === 4 ? box[0] : 0));
  background.setAttribute('y', String(box.length === 4 ? box[1] : 0));
  background.setAttribute('width', '100%');
  background.setAttribute('height', '100%');
  background.setAttribute('fill', '#ffffff');
  el.insertBefore(background, el.firstChild);
  const markup = new XMLSerializer()
    .serializeToString(el)
    .replace(/font-family:\s*inherit/g, `font-family:${EXPORT_FONT}`);
  return { markup, width, height };
}

function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadDiagramSvg(svg: string, fileName: string): void {
  saveBlob(new Blob([exportableSvg(svg).markup], { type: 'image/svg+xml;charset=utf-8' }), `${fileName}.svg`);
}

/** PNG al doble de resolución (nítido al pegarlo en Word, Teams o el informe). */
export async function downloadDiagramPng(svg: string, fileName: string): Promise<void> {
  const { markup, width, height } = exportableSvg(svg);
  const scale = Math.min(2, 16000 / Math.max(width, height));
  const image = new Image();
  const loaded = new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = reject;
  });
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  try {
    await loaded;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('png');
    saveBlob(blob, `${fileName}.png`);
  } catch {
    // Si el navegador no deja convertirlo, al menos se descarga el SVG.
    downloadDiagramSvg(svg, fileName);
  }
}
