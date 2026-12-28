/**
 * Markdown mínimo y seguro para las respuestas del agente de la HU: bloques de código,
 * código en línea, negrita, títulos, listas, tablas y diagramas ```mermaid (se dibujan aparte). Todo el texto se escapa antes de formatear.
 */
export function renderAgentMarkdown(text: string): string {
  const blocks: string[] = [];
  // 1) Bloques ```lang … ``` fuera del flujo para no tocar su contenido.
  const withoutCode = String(text || '').replace(/```([\w+-]*)\n?([\s\S]*?)```/g, (_m, lang: string, code: string) => {
    const body = escapeHtml(code.replace(/\n$/, ''));
    // ```mermaid: el chat lo dibuja (ver mermaid-diagrams.ts); mientras tanto, o si falla, se ve el código.
    blocks.push(
      lang.toLowerCase() === 'mermaid'
        ? `<div class="md-diagram"><pre class="md-code md-diagram-source"><code>${body}</code></pre></div>`
        : `<pre class="md-code"${lang ? ` data-lang="${escapeHtml(lang)}"` : ''}><code>${body}</code></pre>`,
    );
    return `\u0000${blocks.length - 1}\u0000`;
  });

  const lines = escapeHtml(withoutCode).split('\n');
  const html: string[] = [];
  let list: 'ul' | 'ol' | null = null;
  const closeList = () => {
    if (list) {
      html.push(`</${list}>`);
      list = null;
    }
  };
  // "### Fuentes": lo que sigue (hasta el próximo título) queda plegado; el QA lo abre si quiere revisar archivo:línea.
  let inSources = false;
  const closeSources = () => {
    if (inSources) {
      closeList();
      html.push('</details>');
      inSources = false;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimEnd();
    // Tabla: fila de encabezado | a | b |, fila separadora |---|:---:| y filas hasta la primera sin barras.
    if (isTableRow(line) && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      closeList();
      const aligns = splitRow(lines[i + 1]).map((cell) =>
        /^:-+:$/.test(cell) ? 'center' : /^-+:$/.test(cell) ? 'right' : '',
      );
      const header = splitRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && isTableRow(lines[i].trimEnd())) rows.push(splitRow(lines[i++].trimEnd()));
      i--;
      const cell = (tag: string, text: string, index: number) =>
        `<${tag}${aligns[index] ? ` class="md-align-${aligns[index]}"` : ''}>${inline(text)}</${tag}>`;
      html.push(
        '<div class="md-table-wrap"><table class="md-table"><thead><tr>' +
          header.map((text, index) => cell('th', text, index)).join('') +
          '</tr></thead><tbody>' +
          rows
            .map((row) => '<tr>' + header.map((_h, index) => cell('td', row[index] ?? '', index)).join('') + '</tr>')
            .join('') +
          '</tbody></table></div>',
      );
      continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      closeList();
      html.push('<hr class="md-rule">');
      continue;
    }
    const placeholder = line.trim().match(/^\u0000(\d+)\u0000$/);
    if (placeholder) {
      closeList();
      html.push(blocks[Number(placeholder[1])]);
      continue;
    }
    const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
    const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (bullet || ordered) {
      const kind = bullet ? 'ul' : 'ol';
      if (list !== kind) {
        closeList();
        html.push(`<${kind}>`);
        list = kind;
      }
      html.push(`<li>${inline((bullet || ordered)![1])}</li>`);
      continue;
    }
    closeList();
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    if (heading) {
      closeSources();
      if (/^\W*(fuentes|referencias)\b/i.test(heading[1])) {
        html.push(`<details class="md-sources"><summary>${inline(heading[1])}</summary>`);
        inSources = true;
      } else {
        html.push(`<p class="md-heading">${inline(heading[1])}</p>`);
      }
      continue;
    }
    if (!line.trim()) continue;
    html.push(`<p>${inline(line)}</p>`);
  }
  closeList();
  closeSources();
  // Placeholders que quedaron dentro de un párrafo.
  return html.join('').replace(/\u0000(\d+)\u0000/g, (_m, i) => blocks[Number(i)]);
}

function isTableRow(line: string): boolean {
  const t = line.trim();
  return t.length > 1 && t.startsWith('|') && t.includes('|', 1);
}

function isTableSeparator(line: string): boolean {
  const cells = splitRow(line.trimEnd());
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

/** Celdas de una fila | a | b |: respeta `código con | adentro` y \| escapado. */
function splitRow(line: string): string[] {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
  const cells: string[] = [];
  let current = '';
  let inCode = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === '\\' && t[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (ch === '`') inCode = !inCode;
    if (ch === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function inline(text: string): string {
  return text
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(«:])\*([^*\s](?:[^*<]*[^*\s<])?)\*(?=$|[\s).,;:»])/g, '$1<em>$2</em>');
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
