/** Tamaño del texto al dibujar y el mínimo con el que se deja encoger (de ahí en adelante, se desplaza). */
export const FONT_SIZE = 14;
export const MIN_READABLE = 10;

export function sizeOf(svg: string): [width: number, height: number] {
  const [, , width = 0, height = 0] = (/viewBox="([^"]+)"/.exec(svg)?.[1] ?? '').split(/[\s,]+/).map(Number);
  return [width, height];
}

const ZOOM_STEP = 1.25;

/**
 * Muestra el diagrama a pantalla completa. Abre ajustado a la ventana (sin bajar de una letra legible) y se
 * acerca o aleja con los botones o Ctrl + rueda. Se cierra con Esc, la X o el fondo.
 */
export function openDiagramViewer(svg: string, fileName = 'diagrama'): void {
  document.querySelector('.hu-diagram-viewer')?.remove();
  const overlay = document.createElement('div');
  overlay.className = 'hu-diagram-viewer';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Diagrama ampliado');
  Object.assign(overlay.style, {
    position: 'fixed',
    inset: '0',
    zIndex: '1200',
    background: 'rgba(0,0,0,.55)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 'min(16px, 2vw)',
  });
  const panel = document.createElement('div');
  Object.assign(panel.style, {
    background: '#fff',
    borderRadius: '14px',
    width: '100%',
    maxWidth: '1600px',
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
  });
  const content = document.createElement('div');
  content.className = 'hu-diagram-content';
  Object.assign(content.style, { flex: '1', overflow: 'auto', padding: '16px', minHeight: '0' });
  content.innerHTML = svg;
  const drawing = content.querySelector('svg');
  const [width, height] = sizeOf(svg);
  let scale = 1;
  const zoom = (next: number) => {
    scale = Math.min(3, Math.max(0.2, next));
    if (drawing && width) drawing.style.width = `${Math.round(width * scale)}px`;
  };
  const fit = () => {
    const inside = Math.min((content.clientWidth - 32) / width, (content.clientHeight - 32) / height);
    zoom(Math.min(1.25, Math.max(MIN_READABLE / FONT_SIZE, inside)));
    // Si no cabe completo, empieza arriba y centrado: los diagramas salen del medio.
    content.scrollTo(Math.max(0, (content.scrollWidth - content.clientWidth) / 2), 0);
  };
  if (drawing) Object.assign(drawing.style, { maxWidth: 'none', height: 'auto', display: 'block', margin: '0 auto' });

  const actions = diagramToolbar(svg, fileName);
  addToolbarButton(actions, {
    label: '−',
    title: 'Alejar',
    name: 'md-diagram-zoom-out',
    action: () => zoom(scale / ZOOM_STEP),
  });
  addToolbarButton(actions, {
    label: '+',
    title: 'Acercar',
    name: 'md-diagram-zoom-in',
    action: () => zoom(scale * ZOOM_STEP),
  });
  addToolbarButton(actions, { label: 'Ajustar', title: 'Ajustar a la ventana', name: 'md-diagram-fit', action: fit });
  Object.assign(actions.style, { display: 'flex', flexWrap: 'wrap', gap: '6px', flex: '1' });
  const dismiss = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
  };
  const close = addToolbarButton(actions, { label: '✕', title: 'Cerrar', name: 'md-diagram-close', action: dismiss });
  close.setAttribute('aria-label', 'Cerrar');
  close.style.marginLeft = 'auto';
  const header = document.createElement('div');
  Object.assign(header.style, { display: 'flex', padding: '10px 12px', borderBottom: '1px solid #e5e5ea' });
  header.appendChild(actions);
  panel.append(header, content);
  overlay.appendChild(panel);

  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') dismiss();
  };
  content.addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      zoom(event.deltaY < 0 ? scale * 1.1 : scale / 1.1);
    },
    { passive: false },
  );
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) dismiss();
  });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(overlay);
  fit();
  close.focus();
}

interface ToolbarButton {
  label: string;
  title: string;
  /** Clase propia del botón (para pruebas y estilos). */
  name: string;
  action: () => void;
}

function addToolbarButton(toolbar: HTMLElement, { label, title, name, action }: ToolbarButton): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = `md-diagram-expand ${name}`;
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
    // En el celular, del tamaño de un dedo.
    minHeight: window.matchMedia('(max-width: 768px)').matches ? '40px' : '0',
  });
  el.addEventListener('click', (event) => {
    event.stopPropagation();
    action();
  });
  toolbar.appendChild(el);
  return el;
}

/** Botones "PNG", "SVG" y (opcional) "Ampliar" de un diagrama. */
export function diagramToolbar(svg: string, fileName: string, onExpand?: () => void): HTMLDivElement {
  const toolbar = document.createElement('div');
  toolbar.className = 'md-diagram-toolbar';
  addToolbarButton(toolbar, {
    label: '⬇ PNG',
    title: 'Descargar como imagen PNG',
    name: 'md-diagram-png',
    action: () => void downloadDiagramPng(svg, fileName),
  });
  addToolbarButton(toolbar, {
    label: '⬇ SVG',
    title: 'Descargar como SVG (se puede ampliar sin perder calidad)',
    name: 'md-diagram-svg-download',
    action: () => downloadDiagramSvg(svg, fileName),
  });
  if (onExpand) {
    addToolbarButton(toolbar, {
      label: 'Ampliar',
      title: 'Ver a pantalla completa',
      name: 'md-diagram-open',
      action: onExpand,
    });
  }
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
