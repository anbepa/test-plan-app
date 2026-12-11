import { ModelCatalog, chooseStageModel, cleanStageModels, pickLightModel, sanitizeStageModels } from './ai-model-router';
import { PROMPTS } from '../../config/prompts.config';

const catalog = (over: Partial<ModelCatalog> = {}): ModelCatalog => ({
  verified: true,
  selectedModel: 'big-model',
  models: [
    { id: 'big-model', category: 'powerful', multiplier: 1 },
    { id: 'tiny-model', category: 'lightweight', multiplier: 0.33 },
    { id: 'other', category: 'versatile', multiplier: 1 },
  ],
  ...over,
});

describe('ai-model-router', () => {
  it('sin etapa activa no cambia el modelo (modo manual intacto)', () => {
    expect(chooseStageModel(null, {}, catalog()).model).toBe('');
  });

  it('etapa liviana en automático: el más barato que existe en la cuenta', () => {
    const c = chooseStageModel('criteria', {}, catalog());
    expect(c.model).toBe('tiny-model');
    expect(c.reason).toContain('x0.33');
  });

  it('etapa fuerte en automático: modelo de la conexión', () => {
    expect(chooseStageModel('judge', {}, catalog()).model).toBe('');
  });

  it('sin uno claramente más barato usa el de la conexión', () => {
    const only = catalog({ models: [{ id: 'big-model', category: 'powerful', multiplier: 1 }, { id: 'other', multiplier: 1 }] });
    expect(chooseStageModel('sections', {}, only).model).toBe('');
    expect(pickLightModel(only)).toBeNull();
  });

  it('nunca pide un modelo que la cuenta no tiene ni con catálogo sin verificar', () => {
    expect(chooseStageModel('judge', { judge: 'ghost' }, catalog()).model).toBe('');
    expect(chooseStageModel('judge', { judge: 'other' }, catalog()).model).toBe('other');
    expect(chooseStageModel('criteria', {}, catalog({ verified: false })).model).toBe('');
    expect(chooseStageModel('criteria', { criteria: 'other' }, null).model).toBe('');
  });

  it('limpia los ids guardados que no existen', () => {
    const out = cleanStageModels({ judge: 'ghost', criteria: 'tiny-model' }, catalog());
    expect(out.models.judge).toBe('');
    expect(out.models.criteria).toBe('tiny-model');
    expect(out.removed.length).toBe(1);
    expect(cleanStageModels({ judge: 'ghost' }, catalog({ verified: false })).removed).toEqual([]);
  });

  it('sanea lo guardado: etapas desconocidas e ids inválidos', () => {
    const out = sanitizeStageModels({ judge: ' gpt-x ', hack: 'x', sections: 'a b; drop' });
    expect(out.judge).toBe('gpt-x');
    expect((out as any).hack).toBeUndefined();
    expect(out.sections).toBe('');
  });
});

describe('prompt de escenarios amigable con caché', () => {
  it('por defecto conserva el orden del modo manual (datos antes de reglas)', () => {
    const p = (PROMPTS as any).DIRECT_GENERATION_PROMPT('HU texto', '- **CA-01** regla', 'Automática', '', '', 'criteria');
    expect(p.indexOf('HISTORIA DE USUARIO')).toBeLessThan(p.indexOf('REGLAS (criteriaMap)'));
  });

  it('en modo caché las reglas van primero y son idénticas entre HU distintas', () => {
    const a = (PROMPTS as any).DIRECT_GENERATION_PROMPT('HU A', '- **CA-01** a', 'Automática', '', '', 'criteria', true);
    const b = (PROMPTS as any).DIRECT_GENERATION_PROMPT('HU B', '- **CA-09** b', 'Automática', 'otro', '', 'criteria', true);
    const cut = a.indexOf('DATOS DE ESTA HU');
    expect(cut).toBeGreaterThan(2000);
    expect(a.slice(0, cut)).toBe(b.slice(0, cut));
  });
});
