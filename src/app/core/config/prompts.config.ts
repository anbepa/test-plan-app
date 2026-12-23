import { DIRECT_GENERATION_PROMPT, DIRECT_REFINE_PROMPT } from './prompts-cases';
import { RISK_STRATEGY_PROMPT, SCOPE, STATIC_SECTION_ENHANCEMENT } from './prompts-plan';

export {
  compactCodeContextForGeneration,
  unconfirmedCodes,
  CASE_FIELD_RULES,
  generationCodeContext,
} from './prompts-code-context';

export const PROMPTS = {
  SCOPE,
  STATIC_SECTION_ENHANCEMENT,
  RISK_STRATEGY_PROMPT,
  DIRECT_GENERATION_PROMPT,
  DIRECT_REFINE_PROMPT,
};
