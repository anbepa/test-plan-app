/**
 * Dibuja los bloques ```mermaid de las respuestas del agente (div.md-diagram con el código dentro).
 * La librería se carga solo la primera vez que aparece un diagrama. Si el código no es válido,
 * queda el código visible con un aviso, para que el QA pueda copiarlo o pedir que lo corrija.
 */
import { diagramToolbar, FONT_SIZE, MIN_READABLE, openDiagramViewer, sizeOf } from './diagram-viewer';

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
          flowchart: {
            htmlLabels: false,
            useMaxWidth: false,
            wrappingWidth: 220,
            nodeSpacing: 30,
            rankSpacing: 40,
            subGraphTitleMargin: { top: 4, bottom: 14 },
          },
          // Los mensajes en varias líneas: en una sola, el diagrama medía 3.000 px y encogido no se leía.
          sequence: {
            useMaxWidth: false,
            wrap: true,
            width: 170,
            actorMargin: 40,
            messageMargin: 30,
            actorFontSize: FONT_SIZE,
            messageFontSize: FONT_SIZE,
            noteFontSize: FONT_SIZE,
          },
          themeVariables: { noteBkgColor: '#fff6db', noteTextColor: '#4a3a00', noteBorderColor: '#e0c060' },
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
      const svg = await drawToFit(mermaid, id, drawable, el.clientWidth);
      const fileName = `${fileBase.replace(/[^\w.-]+/g, '-')}-${++downloads}`;
      const figure = document.createElement('div');
      figure.className = 'md-diagram-svg';
      figure.innerHTML = svg;
      keepReadable(figure.querySelector('svg'));
      // En el panel se encoge hasta donde se pueda leer; clic (o "Ampliar") lo abre a tamaño real.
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

/** Un flowchart que sale mucho más ancho que el chat (diez cajas en fila) se dibuja en el otro sentido si así cabe mejor. */
async function drawToFit(mermaid: MermaidApi, id: string, code: string, available: number): Promise<string> {
  const { svg } = await mermaid.render(id, code);
  const [width, height] = sizeOf(svg);
  if (width < 1.5 * (available || 800) || width < 1.2 * height) return svg;
  const turned = code.replace(
    /^(\s*(?:flowchart|graph)\s+)(TD|TB|LR|RL)\b/i,
    (_m, head, way) => head + (/^T/i.test(way) ? 'LR' : 'TD'),
  );
  if (turned === code) return svg;
  const other = await mermaid.render(`${id}-t`, turned);
  return sizeOf(other.svg)[0] < 0.75 * width ? other.svg : svg;
}

/** Ancho mínimo del dibujo: si no cabe en el chat con letra legible, el recuadro se desplaza. */
function keepReadable(svg: SVGSVGElement | null): void {
  const width = Number((svg?.getAttribute('viewBox') || '').split(/[\s,]+/)[2]);
  if (svg && width) svg.style.minWidth = `${Math.round((width * MIN_READABLE) / FONT_SIZE)}px`;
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
      const participant = /^(\s*(?:participant|actor)\s+)(\S+)(?:\s+as\s+(.+))?\s*$/.exec(line);
      if (participant) {
        const [, head, id, name = id] = participant;
        return `${head}${id} as ${breakLongNames(name)}`;
      }
      const colon = line.indexOf(':');
      if (colon < 0 || /^\s*(autonumber|%%)/.test(line)) return line;
      const text = line
        .slice(colon + 1)
        .replace(/;/g, ',')
        .replace(/#(?=\w)/g, 'nro. ')
        .replace(/#/g, '')
        // Así el nombre del método y sus datos pueden ir en líneas distintas.
        .replace(/(\w{12,})\((?=\w)/g, '$1 (');
      const isBlock = /^\s*(alt|else|opt|loop|par|and|critical|option|break|rect|box|title)\b/.test(line);
      return line.slice(0, colon + 1) + (isBlock ? text : wrapLongWords(text));
    })
    .join('\n');
}

/** Largo aproximado en letras minúsculas: las mayúsculas ocupan más. */
const textSize = (text: string) => text.length + 0.35 * (text.match(/[A-ZÁÉÍÓÚÑ]/g) ?? []).length;

/**
 * Mermaid corta con un guion la palabra que no cabe («Mainten-ance»), y así ya no se puede copiar ni buscar.
 * El texto que trae una palabra así se reparte aquí en líneas, cortando el nombre por sus partes.
 */
function wrapLongWords(text: string, max = 24): string {
  const words = text.trim().split(/\s+/);
  if (/<br\s*\/?>/i.test(text) || !words.some((word) => textSize(word) > max)) return text;
  const lines: string[] = [];
  for (const word of words) {
    const [first, ...rest] = breakLongNames(word, max).split('<br/>');
    const last = lines.length - 1;
    if (last >= 0 && textSize(`${lines[last]} ${first}`) <= max) lines[last] += ` ${first}`;
    else lines.push(first);
    lines.push(...rest);
  }
  return ` ${lines.join('<br/>')}`;
}

/** Parte un nombre largo (CreateSpecialMaintenanceUseCase, tbl_maintenance_detail) por sus palabras, no a la mitad. */
function breakLongNames(name: string, max = 19): string {
  if (/<br\s*\/?>/i.test(name)) return name;
  const lines: string[] = [];
  for (const part of name.match(/\s+|[_./-]+|[A-ZÁÉÍÓÚÑ]?[^\s_./A-ZÁÉÍÓÚÑ-]+|[A-ZÁÉÍÓÚÑ]+/g) ?? [name]) {
    const last = lines.length - 1;
    if (last >= 0 && textSize((lines[last] + part).trimEnd()) <= max) lines[last] += part;
    else lines.push(part.trimStart());
  }
  return lines
    .map((line) => line.trim())
    .filter(Boolean)
    .join('<br/>');
}
