import { DATA_RECIPE_PROMPTS, DATA_RECIPE_TOOLS } from '../config/code-agent-prompts.config';
import type { CodeAgentEvent, CodeExplorationInput } from '@domain/models/code-agent.model';
import { limitedNotice, recipeLines, section, splitSections } from './code-agent-context.utils';
import { parseArgs } from './code-agent-files.utils';
import type { CodeAgentTools } from './code-agent-tools';
import {
  CODE_AGENT_BUDGET,
  type AppScope,
  type ChatMessage,
  type CodeAgentGateway,
  type CodeAgentResult,
  type ToolArgs,
  type ToolErrorLike,
} from './code-agent-types';

interface DataRecipeDeps {
  gateway: CodeAgentGateway;
  scope: AppScope | null;
  searchApp: CodeAgentTools['searchAppCached'];
  /** Lee un rango de un archivo: los repos de la HU en su versión, los demás en la rama principal. */
  readFile: (repo: string, path: string, startLine: number, endLine: number) => Promise<string>;
  /** Archivos que ya se revisaron ("repo:ruta"): se leen directo, sin buscarlos. */
  knownFiles: string[];
}

const MAX_KNOWN_FILES = 25;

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
    {
      role: 'user',
      content: DATA_RECIPE_PROMPTS.USER(input.description, flow, draft, deps.knownFiles.slice(0, MAX_KNOWN_FILES)),
    },
  ];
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

    const requested = toolCalls.map((call) => ({ call, args: parseArgs(call.function.arguments) }));
    const finished = requested.find(({ call, args }) => call.function.name === 'finish_recipe' && args.recipe);
    const recipe = finished ? recipeLines(String(finished.args.recipe)) : '';
    if (recipe) return recipe;

    const results = await Promise.all(
      requested.map(({ call, args }) =>
        overBudget
          ? 'Presupuesto agotado. Llama a finish_recipe ahora.'
          : runRecipeTool(call.function.name, args, { ...deps, scope }, searched, emit),
      ),
    );
    requested.forEach(({ call }, index) =>
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content:
          results[index].length > CODE_AGENT_BUDGET.maxToolResultChars
            ? `${results[index].slice(0, CODE_AGENT_BUDGET.maxToolResultChars)}\n…[resultado truncado]`
            : results[index],
      }),
    );
  }
  return '';
}

/** Herramientas de la receta: buscar en el aplicativo o leer un archivo. Un fallo se le cuenta al modelo. */
async function runRecipeTool(
  name: string,
  args: ToolArgs,
  deps: DataRecipeDeps & { scope: AppScope },
  searched: Set<string>,
  emit: (event: CodeAgentEvent) => void,
): Promise<string> {
  try {
    if (name === 'search_app') {
      const terms = (Array.isArray(args.terms) ? args.terms : [args.terms])
        .map(String)
        .filter((term) => term.trim().length >= 3 && !searched.has(term.toLowerCase()))
        .slice(0, 4);
      if (!terms.length) return 'Esos términos ya se buscaron o son muy cortos: usa otros o llama a finish_recipe.';
      terms.forEach((term) => searched.add(term.toLowerCase()));
      emit({ type: 'tool', message: `🧪 Buscando “${terms.join(', ')}”` });
      const { matches, limitedTerms } = await deps.searchApp(deps.scope.projectId, deps.scope.repoPrefixes, terms);
      const found = matches.map((match) => `${match.repositoryName}:${match.path}:${match.line}: ${match.text}`);
      const none = limitedTerms.length < terms.length ? 'Sin coincidencias en los repos del aplicativo.' : '';
      return (found.join('\n') || none) + limitedNotice(limitedTerms);
    }
    if (name === 'read_app_file') {
      const repo = String(args.repo || '');
      const path = String(args.path || '');
      if (!repo || !path) return 'Indica repo y path tal como los mostró search_app.';
      emit({ type: 'tool', message: `🧪 Leyendo ${path.split('/').pop()}` });
      const start = Number(args.start_line) || 1;
      const end = Number(args.end_line) || start + 120;
      return await deps.readFile(repo, path, start, Math.min(end, start + 200));
    }
    return name === 'finish_recipe'
      ? 'La receta llegó vacía o sin líneas "- Dato: …". Vuelve a llamar a finish_recipe.'
      : `Herramienta desconocida: ${name}`;
  } catch (caught) {
    const error = caught as ToolErrorLike | null | undefined;
    return `ERROR al ejecutar ${name}: ${error?.error?.message || error?.message || 'Error desconocido'}`;
  }
}
