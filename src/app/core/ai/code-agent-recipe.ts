import { DATA_RECIPE_PROMPTS, DATA_RECIPE_TOOLS } from '../config/code-agent-prompts.config';
import type { CodeAgentEvent, CodeExplorationInput } from '@shared/models/code-agent.model';
import { limitedNotice, recipeLines, section, splitSections } from './code-agent-context.utils';
import { parseArgs } from './code-agent-files.utils';
import type { CodeAgentTools } from './code-agent-tools';
import {
  CODE_AGENT_BUDGET,
  type AppScope,
  type ChatMessage,
  type CodeAgentGateway,
  type CodeAgentResult,
  type ToolErrorLike,
} from './code-agent-types';

interface DataRecipeDeps {
  gateway: CodeAgentGateway;
  scope: AppScope | null;
  searchApp: CodeAgentTools['searchAppCached'];
}

/**
 * Sub-agente corto que completa la "Receta de datos": parte solo del flujo y
 * del borrador (no del historial de exploración), así cuesta pocos tokens.
 * Devuelve las líneas de la receta, o '' si no aporta nada nuevo.
 */
export async function buildDataRecipe(
  deps: DataRecipeDeps,
  context: string,
  input: CodeExplorationInput,
  emit: (event: CodeAgentEvent) => void,
  isCancelled: () => boolean,
  stats: CodeAgentResult['stats'],
): Promise<string> {
  const { gateway, scope } = deps;
  if (!scope || !gateway.searchApp) return '';
  const sections = splitSections(context);
  const flow = section(sections, /flujo de ejecución/i);
  const draft = section(sections, /receta de datos/i);
  if (!flow && !draft) return '';

  emit({ type: 'progress', message: '🧪 Armando la receta de datos de prueba…' });
  const maxSteps = CODE_AGENT_BUDGET.recipeSteps;
  const messages: ChatMessage[] = [
    { role: 'system', content: DATA_RECIPE_PROMPTS.SYSTEM(maxSteps) },
    { role: 'user', content: DATA_RECIPE_PROMPTS.USER(input.description, flow, draft) },
  ];
  // Rama principal de cada repo, según lo que devolvió search_app (para read_app_file).
  const branches = new Map<string, string>();
  const searched = new Set<string>();

  for (let step = 1; step <= maxSteps + 1; step++) {
    if (isCancelled()) return '';
    const overBudget = step > maxSteps;
    if (overBudget) messages.push({ role: 'user', content: DATA_RECIPE_PROMPTS.FORCE_FINISH });
    const { message: reply, usage } = await gateway.llm(messages, {
      tools: DATA_RECIPE_TOOLS,
      forceFinish: overBudget,
      finishTool: 'finish_recipe',
    });
    stats.llmCalls++;
    stats.promptTokens += usage?.prompt_tokens || 0;
    stats.completionTokens += usage?.completion_tokens || 0;
    stats.cachedTokens += usage?.prompt_cache_hit_tokens || 0;

    const toolCalls = (reply.tool_calls || []).filter((call) => call?.function?.name);
    if (!toolCalls.length) return recipeLines(reply.content || '');
    messages.push({ role: 'assistant', content: reply.content || '', tool_calls: toolCalls });

    for (const call of toolCalls) {
      const args = parseArgs(call.function.arguments);
      if (call.function.name === 'finish_recipe') {
        const recipe = recipeLines(String(args.recipe || ''));
        if (recipe) return recipe;
      }
      let result: string;
      try {
        if (overBudget) {
          result = 'Presupuesto agotado. Llama a finish_recipe ahora.';
        } else if (call.function.name === 'search_app') {
          const terms: string[] = (Array.isArray(args.terms) ? args.terms : [args.terms])
            .map(String)
            .filter((term: string) => term.trim().length >= 3 && !searched.has(term.toLowerCase()))
            .slice(0, 4);
          terms.forEach((term) => searched.add(term.toLowerCase()));
          if (!terms.length) {
            result = 'Esos términos ya se buscaron o son muy cortos: usa otros o llama a finish_recipe.';
          } else {
            emit({ type: 'tool', message: `🧪 Buscando “${terms.join(', ')}”` });
            const found = await deps.searchApp(scope.projectId, scope.repoPrefixes, terms);
            found.matches.forEach((match) => match.branch && branches.set(match.repositoryName, match.branch));
            result =
              (found.matches.length
                ? found.matches
                    .map((match) => `${match.repositoryName}:${match.path}:${match.line}: ${match.text}`)
                    .join('\n')
                : found.limitedTerms.length < terms.length
                  ? 'Sin coincidencias en los repos del aplicativo.'
                  : '') + limitedNotice(found.limitedTerms);
          }
        } else if (call.function.name === 'read_app_file') {
          const repo = String(args.repo || '');
          const path = String(args.path || '');
          if (!repo || !path) {
            result = 'Indica repo y path tal como los mostró search_app.';
          } else {
            emit({ type: 'tool', message: `🧪 Leyendo ${path.split('/').pop()}` });
            const start = Number(args.start_line) || 1;
            const end = Number(args.end_line) || start + 120;
            const [file] = await gateway.readFiles(
              { project: scope.projectId, repositoryId: repo, branch: branches.get(repo) || 'trunk' },
              [{ path, startLine: start, endLine: Math.min(end, start + 200) }],
            );
            result = file?.error
              ? `ERROR: ${file.error}`
              : `=== ${repo}:${path} (líneas ${file?.startLine}-${file?.endLine}) ===\n${file?.content || ''}`;
          }
        } else {
          result = `Herramienta desconocida: ${call.function.name}`;
        }
      } catch (caught) {
        const error = caught as ToolErrorLike | null | undefined;
        result = `ERROR al ejecutar ${call.function.name}: ${error?.error?.message || error?.message || 'Error desconocido'}`;
      }
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content:
          result.length > CODE_AGENT_BUDGET.maxToolResultChars
            ? `${result.slice(0, CODE_AGENT_BUDGET.maxToolResultChars)}\n…[resultado truncado]`
            : result,
      });
    }
  }
  return '';
}
