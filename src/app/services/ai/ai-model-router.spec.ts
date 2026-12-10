import { DEFAULT_STAGE_MODELS, resolveStageModel, sanitizeStageModels } from './ai-model-router';
import { PROMPTS } from '../../config/prompts.config';

describe('ai-model-router', () => {
  it('sin etapa activa no cambia el modelo (modo manual intacto)', () => {
    expect(resolveStageModel(null, DEFAULT_STAGE_MODELS, null)).toBe('');
  });

  it('devuelve el modelo de la etapa y vacío si no está configurado', () => {
    expect(resolveStageModel('criteria', DEFAULT_STAGE_MODELS, null)).toBe('gpt-4o-mini');
    expect(resolveStageModel('judge', DEFAULT_STAGE_MODELS, null)).toBe('');
  });

  it('descarta un modelo que no está en el catálogo real de la cuenta', () => {
    expect(resolveStageModel('criteria', DEFAULT_STAGE_MODELS, ['gpt-4o', 'claude-sonnet-4'])).toBe('');
    expect(resolveStageModel('criteria', DEFAULT_STAGE_MODELS, ['GPT-4o-mini'])).toBe('gpt-4o-mini');
  });

  it('sanea lo guardado: etapas desconocidas e ids inválidos', () => {
    const out = sanitizeStageModels({ judge: ' gpt-4.1 ', hack: 'x', sections: 'a b; drop' });
    expect(out.judge).toBe('gpt-4.1');
    expect((out as any).hack).toBeUndefined();
    expect(out.sections).toBe('');
    expect(out.criteria).toBe('gpt-4o-mini');
  });
});

describe('prompt de escenarios amigable con caché', () => {
  const args = ['HU texto', '- **CA-01** regla', 'Automática', '', '', 'criteria'] as const;

  it('por defecto conserva el orden del modo manual (datos antes de reglas)', () => {
    const p = (PROMPTS as any).DIRECT_GENERATION_PROMPT(...args);
    expect(p.indexOf('HISTORIA DE USUARIO')).toBeLessThan(p.indexOf('ETAPA 1'));
  });

  it('en modo caché las reglas van primero y son idénticas entre HU distintas', () => {
    const a = (PROMPTS as any).DIRECT_GENERATION_PROMPT('HU A', '- **CA-01** a', 'Automática', '', '', 'criteria', true);
    const b = (PROMPTS as any).DIRECT_GENERATION_PROMPT('HU B', '- **CA-09** b', 'Automática', 'otro', '', 'criteria', true);
    const cut = a.indexOf('DATOS DE ESTA HU');
    expect(cut).toBeGreaterThan(5000);
    expect(a.slice(0, cut)).toBe(b.slice(0, cut));
    expect(a.indexOf('ETAPA 1')).toBeLessThan(a.indexOf('HU A'));
  });
});
