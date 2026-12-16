/**
 * Markdown mínimo y seguro para las respuestas del agente de la HU: bloques de código,
 * código en línea, negrita, títulos, listas y diagramas ```mermaid (se dibujan aparte). Todo el texto se escapa antes de formatear.
 */
export function renderAgentMarkdown(text: string): string {
  const blocks: string[] = [];
  // 1) Bloques ```lang … ``` fuera del flujo para no tocar su contenido.
  const withoutCode = String(text || '').replace(/```([\w+-]*)\n?([\s\S]*?)```/g, (_m, lang: string, code: string) => {
    const body = escapeHtml(code.replace(/\n$/, ''));
    // ```mermaid: el chat lo dibuja (ver mermaid-diagrams.ts); mientras tanto, o si falla, se ve el código.
    blocks.push(lang.toLowerCase() === 'mermaid'
      ? `<div class="md-diagram"><pre class="md-code md-diagram-source"><code>${body}</code></pre></div>`
      : `<pre class="md-code"${lang ? ` data-lang="${escapeHtml(lang)}"` : ''}><code>${body}</code></pre>`);
    return `\u0000${blocks.length - 1}\u0000`;
  });

  const lines = escapeHtml(withoutCode).split('\n');
  const html: string[] = [];
  let list: 'ul' | 'ol' | null = null;
  const closeList = () => { if (list) { html.push(`</${list}>`); list = null; } };

  for (const raw of lines) {
    const line = raw.trimEnd();
    const placeholder = line.trim().match(/^\u0000(\d+)\u0000$/);
    if (placeholder) { closeList(); html.push(blocks[Number(placeholder[1])]); continue; }
    const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
    const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (bullet || ordered) {
      const kind = bullet ? 'ul' : 'ol';
      if (list !== kind) { closeList(); html.push(`<${kind}>`); list = kind; }
      html.push(`<li>${inline((bullet || ordered)![1])}</li>`);
      continue;
    }
    closeList();
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    if (heading) { html.push(`<p class="md-heading">${inline(heading[1])}</p>`); continue; }
    if (!line.trim()) continue;
    html.push(`<p>${inline(line)}</p>`);
  }
  closeList();
  // Placeholders que quedaron dentro de un párrafo.
  return html.join('').replace(/\u0000(\d+)\u0000/g, (_m, i) => blocks[Number(i)]);
}

function inline(text: string): string {
  return text
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
