import type { QaChatFile, QaToolContext } from '../qa-agent.models';
import { chatFileKind, withFilesNote } from '../chat-files';
import { deskFakes } from '../qa-agent.testing';
import { readAttachment } from './attachment.tools';
import { executeTool, type ToolDefinition } from '../../agent-kit/tool-definition';

const file = (name: string, text: string, type = ''): QaChatFile => ({
  name,
  type,
  size: text.length,
  base64: btoa(text),
});

async function read(files: QaChatFile[], args: Record<string, unknown>) {
  const ctx = deskFakes(files) as unknown as QaToolContext;
  const result = await executeTool(readAttachment as unknown as ToolDefinition<never, QaToolContext>, args, ctx);
  return result.ok ? String(result.data) : `ERROR ${result.error}`;
}

describe('read_attachment', () => {
  it('reconoce qué es cada archivo y le dice al modelo cuáles puede leer', () => {
    expect(
      ['a.PNG', 'b.log', 'c.csv', 'd.xlsx', 'e.pdf', 'f.svg'].map((name) => chatFileKind({ name, type: '' })),
    ).toEqual(['image', 'text', 'table', 'excel', 'other', 'other']);
    const note = withFilesNote('Guárdala', [file('cp1.png', 'x'), file('app.log', 'x')]);
    expect(note).toContain('cp1.png (imagen: no puedes ver su contenido, 1 KB)');
    expect(note).toContain('app.log (texto: léelo con read_attachment, 1 KB)');
    expect(withFilesNote('Hola', [])).toBe('Hola');
  });

  it('devuelve completo un archivo corto, con sus líneas numeradas', async () => {
    const out = await read([file('app.log', 'inicio\r\nERROR en el paso 2\r\n')], { file_name: 'APP.log' });
    expect(out).toContain('2 líneas · completo');
    expect(out).toContain('2: ERROR en el paso 2');
  });

  it('de un log largo muestra los errores y el final; con grep o un rango, lo pedido', async () => {
    const lines = Array.from({ length: 5000 }, (_, i) => (i === 2499 ? 'Caused by: saldo nulo' : `linea ${i + 1}`));
    const files = [file('app.log', lines.join('\n'))];
    const summary = await read(files, { file_name: 'app.log' });
    expect(summary).toContain('1 líneas de error');
    expect(summary).toContain('2500: Caused by: saldo nulo');
    expect(summary).toContain('5000: linea 5000');
    expect(summary).not.toContain('100: linea 100\n');
    const found = await read(files, { file_name: 'app.log', grep: 'saldo (nulo' });
    expect(found).toContain('sin coincidencias');
    expect(await read(files, { file_name: 'app.log', grep: 'saldo nul.' })).toContain('2499: linea 2499');
    expect(await read(files, { file_name: 'app.log', from_line: 10, to_line: 11 })).toContain(
      '10: linea 10\n11: linea 11',
    );
  });

  it('muestra un CSV por columnas y explica lo que no puede leer', async () => {
    expect(await read([file('d.csv', 'nit;valor\n900;15')], { file_name: 'd.csv' })).toContain('2: 900 | 15');
    expect(await read([file('cp1.png', 'x')], { file_name: 'cp1.png' })).toContain('no puedes ver su contenido');
    expect(await read([file('doc.pdf', 'x')], { file_name: 'doc.pdf' })).toContain('no se puede leer');
    expect(await read([], { file_name: 'x.log' })).toContain('no ha adjuntado archivos');
  });
});
