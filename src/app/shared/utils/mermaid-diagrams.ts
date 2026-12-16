/**
 * Dibuja los bloques ```mermaid de las respuestas del agente (div.md-diagram con el código dentro).
 * La librería se carga solo la primera vez que aparece un diagrama. Si el código no es válido,
 * queda el código visible con un aviso, para que el QA pueda copiarlo o pedir que lo corrija.
 */
let mermaidLoader: Promise<any> | null = null;
let counter = 0;

function loadMermaid(): Promise<any> {
  if (!mermaidLoader) {
    mermaidLoader = import('mermaid').then((module) => {
      const mermaid = module.default;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: 'neutral',
        fontFamily: 'inherit',
        // Tamaño real en el visor ampliado; en el panel el CSS lo encoge al ancho del chat.
        flowchart: { htmlLabels: false, useMaxWidth: false },
        sequence: { useMaxWidth: false },
      });
      return mermaid;
    }).catch((error) => { mermaidLoader = null; throw error; });
  }
  return mermaidLoader;
}

/** Dibuja los diagramas pendientes dentro de root. Devuelve cuántos dibujó. */
export async function renderMermaidDiagrams(root: HTMLElement | null | undefined): Promise<number> {
  if (!root) return 0;
  const pending = Array.from(root.querySelectorAll<HTMLElement>('.md-diagram:not([data-state])'))
    // El borrador en vivo cambia a cada instante: se dibuja cuando la respuesta termina.
    .filter((el) => !el.closest('.run-draft'));
  if (!pending.length) return 0;
  pending.forEach((el) => el.setAttribute('data-state', 'loading'));

  let mermaid: any;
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
      let drawable = code;
      try {
        await mermaid.parse(drawable);
      } catch (error) {
        const repaired = repairMermaid(code);
        if (repaired === code) throw error;
        await mermaid.parse(repaired);
        drawable = repaired;
      }
      const { svg } = await mermaid.render(id, drawable);
      const figure = document.createElement('div');
      figure.className = 'md-diagram-svg';
      figure.innerHTML = svg;
      // En el panel se ve completo y encogido; clic (o "Ampliar") lo abre a tamaño real.
      figure.title = 'Clic para ampliar';
      figure.addEventListener('click', () => openDiagramViewer(svg));
      const toolbar = document.createElement('div');
      toolbar.className = 'md-diagram-toolbar';
      const expand = document.createElement('button');
      expand.type = 'button';
      expand.className = 'md-diagram-expand';
      expand.textContent = 'Ampliar';
      expand.addEventListener('click', () => openDiagramViewer(svg));
      toolbar.appendChild(expand);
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
      markFailed(el, 'No se pudo dibujar el diagrama (el código tiene un error). Puedes copiarlo en mermaid.live o pedirle al agente que lo corrija.');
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
  return code.split('\n').map((line) => {
    let out = line.replace(/(?<=^\s*|[>|&]\s*)(\w+)\[\((?!")(.*?)\)\]/g, (_m, id, text) => `${id}[(${quote(text)})]`);
    for (const [open, close] of [['[', ']'], ['{', '}']] as const) {
      const o = open === '[' ? '\\[' : '\\{';
      const c = close === ']' ? '\\]' : '\\}';
      // Solo cuentan los nodos: id al inicio de la línea o después de una flecha, |texto| o &.
      const node = '(?<=^\\s*|[>|&]\\s*)(\\w+)';
      const openers = out.match(new RegExp(`${node}${o}(?!["(])`, 'g')) || [];
      if (!openers.length) continue;
      // Un solo nodo de ese tipo en la línea: la etiqueta llega hasta el último cierre (admite {1,2} o [x] dentro).
      const pattern = openers.length === 1
        ? new RegExp(`${node}${o}(?!["(])(.*)${c}`)
        : new RegExp(`${node}${o}(?!["(])([^${close === ']' ? '\\]' : '}'}\\n]*)${c}`, 'g');
      out = out.replace(pattern, (_m, id, text) => `${id}${open}${quote(text)}${close}`);
    }
    return out;
  }).join('\n');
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
export function openDiagramViewer(svg: string): void {
  document.querySelector('.hu-diagram-viewer')?.remove();
  const overlay = document.createElement('div');
  overlay.className = 'hu-diagram-viewer';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-label', 'Diagrama ampliado');
  Object.assign(overlay.style, {
    position: 'fixed', inset: '0', zIndex: '1200', background: 'rgba(0,0,0,.55)',
    display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px',
  });
  const panel = document.createElement('div');
  Object.assign(panel.style, {
    position: 'relative', background: '#fff', borderRadius: '14px', width: '100%', maxWidth: '1400px',
    height: '100%', maxHeight: 'calc(100dvh - 32px)', overflow: 'auto', padding: '44px 16px 16px', boxSizing: 'border-box',
  });
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '✕';
  close.setAttribute('aria-label', 'Cerrar');
  Object.assign(close.style, {
    position: 'sticky', top: '0', float: 'right', marginTop: '-36px', width: '32px', height: '32px', borderRadius: '50%',
    border: '1px solid #d2d2d7', background: '#fff', cursor: 'pointer', fontSize: '14px', boxShadow: 'none', minHeight: '0',
  });
  const content = document.createElement('div');
  content.innerHTML = svg;
  const svgEl = content.querySelector('svg');
  if (svgEl) Object.assign(svgEl.style, { maxWidth: 'none', height: 'auto', display: 'block', margin: '0 auto' });
  panel.append(close, content);
  overlay.appendChild(panel);
  const dismiss = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss(); };
  close.addEventListener('click', dismiss);
  overlay.addEventListener('click', (event) => { if (event.target === overlay) dismiss(); });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(overlay);
  close.focus();
}
