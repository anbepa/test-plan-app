import JSZip from 'jszip';
import type { HUData } from '@domain/models/hu-data.model';
import { buildPlanDocument, type PlanDocument } from './plan-word-document';

const plan = (changes: Partial<PlanDocument> = {}): PlanDocument => ({
  title: 'Pagos',
  repositoryLink: '',
  outOfScope: '',
  strategy: '',
  limitations: '',
  assumptions: '',
  team: '',
  huList: [],
  ...changes,
});

/** Textos del documento, en el orden en que se leen. */
async function textsOf(data: PlanDocument): Promise<string[]> {
  const zip = await JSZip.loadAsync(await (await buildPlanDocument(data)).arrayBuffer());
  const xml = await zip.file('word/document.xml')!.async('string');
  return Array.from(
    new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagName('w:t'),
    (t) => t.textContent!,
  );
}

describe('buildPlanDocument', () => {
  it('escribe las siete secciones en orden y avisa las que están vacías', async () => {
    const texts = await textsOf(plan());
    expect(texts.filter((text) => /^\d\. /.test(text))).toEqual([
      '1. ALCANCE',
      '2. Fuera de Alcance',
      '3. Estrategia',
      '4. Casos de Prueba',
      '5. Limitaciones',
      '6. Supuestos',
      '7. Equipo de trabajo',
    ]);
    expect(texts[0]).toBe('Plan de Pruebas: Pagos');
    expect(texts.at(-3)).toBe('No especificado');
  });

  it('lista el alcance y los escenarios de cada HU', async () => {
    const hu = { id: '10', title: 'Carga', generatedScope: 'Carga masiva', detailedTestCases: [{ title: 'Uno' }] };
    const texts = await textsOf(plan({ huList: [hu, { id: '11', title: 'Vacía' }] as unknown as HUData[] }));
    for (const text of ['HU 10', 'Carga masiva', 'ID 10: Carga', 'Uno', 'No hay casos de prueba para esta HU.']) {
      expect(texts).toContain(text);
    }
  });

  it('separa rol y nombre del equipo e ignora las líneas vacías', async () => {
    const texts = await textsOf(plan({ team: 'QA - Banco: Ana\n\nLíder' }));
    expect(texts.slice(texts.indexOf('Responsabilidades') + 1).filter(Boolean)).toEqual(['QA - Banco', 'Ana', 'Líder']);
  });
});
