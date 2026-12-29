import type { CodeAgentEvent, CodeExplorationInput } from '@domain/models/code-agent.model';
import { CODE_AGENT_PROMPTS } from '../config/code-agent-prompts.config';
import { isQuotaError } from './ai-quota';
import { judgeFacts, mergeJudgeVotes } from './code-agent-context.utils';
import { CODE_AGENT_BUDGET, type CodeAgentGateway, type CodeAgentResult } from './code-agent-types';
import { criteriaIds } from './criteria-normalizer';

interface JudgeDeps {
  gateway: CodeAgentGateway;
  emit: (event: CodeAgentEvent) => void;
  isCancelled: () => boolean;
  stats: CodeAgentResult['stats'];
}

const COVERAGE_LINE = /^\s*[-*]\s*\[(CA-\d+)\]/;
const coverageId = (line: string): string => line.match(COVERAGE_LINE)?.[1] ?? '';

/** Grupos parejos: con todos juntos, una HU de muchos criterios agota el tope de la respuesta y llega cortada. */
export function criteriaBatches(ids: string[], max = CODE_AGENT_BUDGET.judgeCriteria): string[][] {
  const groups = Math.max(1, Math.ceil(ids.length / max));
  const size = Math.ceil(ids.length / groups);
  return Array.from({ length: groups }, (_, index) => ids.slice(index * size, (index + 1) * size));
}

/**
 * Contrasta los criterios con las reglas literales del código (llamadas cortas, sin herramientas) y devuelve
 * las líneas de cobertura, una por criterio. '' si no hubo respuesta. Lo que quede sin veredicto se pregunta
 * una vez más y, si sigue faltando, se avisa: un criterio nunca se pierde en silencio.
 */
export async function judgeCriteria(deps: JudgeDeps, input: CodeExplorationInput, context: string): Promise<string> {
  const { gateway, emit, isCancelled, stats } = deps;
  const question = CODE_AGENT_PROMPTS.JUDGE_USER(input.description, input.acceptanceCriteria, judgeFacts(context));
  let quotaReached = false;

  const ask = async (instructions: string): Promise<string> => {
    try {
      const { message, usage } = await gateway.llm(
        [
          { role: 'system', content: CODE_AGENT_PROMPTS.JUDGE_SYSTEM },
          { role: 'user', content: `${question}${instructions}` },
        ],
        { tools: [], forceFinish: false },
      );
      stats.llmCalls++;
      stats.promptTokens += usage?.prompt_tokens || 0;
      stats.completionTokens += usage?.completion_tokens || 0;
      stats.cachedTokens += usage?.prompt_cache_hit_tokens || 0;
      return message.content || '';
    } catch (error: unknown) {
      quotaReached ||= isQuotaError(error);
      return '';
    }
  };

  const ids = criteriaIds(input.acceptanceCriteria);
  const batches = criteriaBatches(ids);
  const verdicts = await Promise.all(
    batches.map(async (batch) => {
      const only = batches.length > 1 ? CODE_AGENT_PROMPTS.JUDGE_ONLY(batch) : '';
      const votes = await Promise.all(Array.from({ length: CODE_AGENT_BUDGET.judgeVotes }, () => ask(only)));
      return coverageLines(mergeJudgeVotes(votes.filter(Boolean)), batches.length > 1 ? batch : []);
    }),
  );
  const lines = verdicts.flat();
  const pending = () => ids.filter((id) => !lines.some((line) => coverageId(line) === id));

  if ((pending().length || !lines.length) && !quotaReached && !isCancelled()) {
    const missing = pending();
    emit({ type: 'progress', message: 'El contraste llegó incompleto: se repite en formato compacto…' });
    const only = lines.length ? CODE_AGENT_PROMPTS.JUDGE_ONLY(missing) : '';
    lines.push(...coverageLines(await ask(`${only}${CODE_AGENT_PROMPTS.JUDGE_COMPACT}`), missing));
  }
  if (lines.length && pending().length) {
    emit({ type: 'tool', message: `⚠️ Sin contrastar con el código: ${pending().join(', ')}.` });
  }
  return lines.sort((a, b) => ids.indexOf(coverageId(a)) - ids.indexOf(coverageId(b))).join('\n');
}

/** Líneas de cobertura de una respuesta; con `ids`, solo las de esos criterios. */
function coverageLines(output: string, ids: string[]): string[] {
  return output
    .split('\n')
    .filter((line) => COVERAGE_LINE.test(line) && (!ids.length || ids.includes(coverageId(line))));
}
