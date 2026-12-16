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
        flowchart: { htmlLabels: false, useMaxWidth: true },
        sequence: { useMaxWidth: true },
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
      await mermaid.parse(code);
      const { svg } = await mermaid.render(id, code);
      const figure = document.createElement('div');
      figure.className = 'md-diagram-svg';
      figure.innerHTML = svg;
      const details = document.createElement('details');
      details.className = 'md-diagram-code';
      const summary = document.createElement('summary');
      summary.textContent = 'Ver código del diagrama';
      details.appendChild(summary);
      if (source) details.appendChild(source);
      el.replaceChildren(figure, details);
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

function markFailed(el: HTMLElement, message: string): void {
  el.setAttribute('data-state', 'error');
  if (el.querySelector('.md-diagram-error')) return;
  const note = document.createElement('p');
  note.className = 'md-diagram-error';
  note.textContent = message;
  el.prepend(note);
}
