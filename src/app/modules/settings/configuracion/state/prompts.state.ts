import { inject } from '@angular/core';
import { HuAgentPromptsService } from '@core/ai/hu-agent-prompts.service';
import { QaAgentPromptsService } from '@core/ai/qa-agent/qa-agent-prompts.service';

import { PlanDataState } from './plan-data.state';
import { PromptListState } from './prompt-list.state';

/** Prompts frecuentes de cada agente (botones de su chat), por usuario. */
export abstract class PromptsState extends PlanDataState {
  readonly huPrompts = new PromptListState(inject(HuAgentPromptsService), 'agente de la HU');
  readonly qaPrompts = new PromptListState(inject(QaAgentPromptsService), 'Agente de QA');
  readonly promptLists = [this.huPrompts, this.qaPrompts];
}
