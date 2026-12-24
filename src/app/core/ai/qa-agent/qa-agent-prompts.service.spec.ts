import { TestBed } from '@angular/core/testing';
import { pendingBlank } from '@domain/models/agent-prompts/agent-prompt.model';
import { createFakePorts, provideFakePorts } from '../../../../testing/fake-ports';
import { AGENT_PROMPT_LIMITS } from '../agent-prompts.service';
import { DEFAULT_QA_AGENT_PROMPTS, QaAgentPromptsService } from './qa-agent-prompts.service';
import { routeByKeywords } from './qa-agent-tools';

describe('Prompts del Agente de QA', () => {
  const byId = (id: string) => DEFAULT_QA_AGENT_PROMPTS.find((prompt) => prompt.id === id)!.text;

  it('trae 10 prompts predeterminados, distintos y dentro de los límites', () => {
    expect(DEFAULT_QA_AGENT_PROMPTS.length).toBe(10);
    expect(new Set(DEFAULT_QA_AGENT_PROMPTS.map((prompt) => prompt.id)).size).toBe(10);
    expect(new Set(DEFAULT_QA_AGENT_PROMPTS.map((prompt) => prompt.label)).size).toBe(10);
    for (const prompt of DEFAULT_QA_AGENT_PROMPTS) {
      expect(prompt.label.length).toBeLessThanOrEqual(AGENT_PROMPT_LIMITS.maxLabel);
    }
  });

  it('cada uno abre las herramientas correctas sin gastar una llamada en elegirlas', () => {
    expect(routeByKeywords(byId('qa-sprint'))).toEqual(['azure', 'plan']);
    expect(routeByKeywords(byId('qa-plans'))).toEqual(['ejecucion', 'plan']);
    expect(routeByKeywords(byId('qa-pipeline'))).toContain('pipelines');
    expect(routeByKeywords(byId('qa-closing'))).toEqual(['azure', 'plan', 'ejecucion', 'codigo']);
    for (const id of ['qa-create-plan', 'qa-e2e', 'qa-risks', 'qa-diagram', 'qa-code']) {
      expect(routeByKeywords(byId(id)))
        .withContext(id)
        .toContain('codigo');
    }
    for (const prompt of DEFAULT_QA_AGENT_PROMPTS) {
      expect(routeByKeywords(prompt.text)).withContext(prompt.id).not.toBeNull();
    }
  });

  it('pendingBlank dice qué falta llenar y no estorba con corchetes propios', () => {
    const scenario = byId('qa-scenario');
    expect(pendingBlank(scenario, DEFAULT_QA_AGENT_PROMPTS)).toBe('[número de CP]');
    const half = scenario.replace('[número de CP]', 'CP2');
    expect(pendingBlank(half, DEFAULT_QA_AGENT_PROMPTS)).toBe('[número de HU]');
    expect(pendingBlank(half.replace('[número de HU]', '8104789'), DEFAULT_QA_AGENT_PROMPTS)).toBe('');
    expect(pendingBlank('Busca el mensaje [error de red]', DEFAULT_QA_AGENT_PROMPTS)).toBe('');
  });

  it('se guardan en la lista del Agente de QA', async () => {
    const ports = createFakePorts();
    TestBed.configureTestingModule({ providers: [provideFakePorts(ports)] });
    const service = TestBed.inject(QaAgentPromptsService);
    expect((await service.load()).length).toBe(10);
    await service.save([{ id: 'x', label: 'Mío', text: 'Pregunta' }]);
    expect(ports.agentPrompts.save).toHaveBeenCalledWith(jasmine.any(String), 'qa', [
      { id: 'x', label: 'Mío', text: 'Pregunta' },
    ]);
  });
});
