import { HU_AGENT_CODE_TOOLS, HU_AGENT_CODE_TOOL_NAMES } from '@core/config/hu-agent-prompts.config';
import type { ModelTool } from '../../agent-kit/tool-definition';

/**
 * Dominio `codigo`: las mismas herramientas de lectura de código del agente HU (search_code,
 * read_files, search_app, list_files, diff_file). Las ejecuta `CodeAgentRunner` tal cual, por eso
 * se declaran con su JSON Schema original y no con zod.
 */
export const CODE_DOMAIN = 'codigo';

export const CODE_MODEL_TOOLS = HU_AGENT_CODE_TOOLS as unknown as ModelTool[];

/** Alcance de search_app cuando no hay repo ni HU abiertos: todos los repos del aplicativo. */
export const ALL_REPOS = '*';

/** Abre un repo por su nombre (sin HU): luego search_code, read_files, list_files y search_app leen ese repo. */
export const OPEN_REPO = 'open_repo';

export const OPEN_REPO_TOOL: ModelTool = {
  type: 'function',
  function: {
    name: OPEN_REPO,
    description:
      'Abre el código de un repositorio por su nombre (o URL de GitHub), sin HU. Úsalo cuando el usuario nombra un repo o pregunta por código que no es de una HU. Si el nombre no es exacto, devuelve los repos del aplicativo parecidos para elegir. Después usa search_code, list_files, read_files y search_app (busca en todos los repos del aplicativo con el índice de código).',
    parameters: {
      type: 'object',
      properties: {
        repo: {
          type: 'string',
          description: 'Nombre del repo (p. ej. NU0139001_SAF_ms_maintenance), parte del nombre o URL.',
        },
      },
      required: ['repo'],
    },
  },
} as unknown as ModelTool;

/** Historial de un repo: últimos commits con autor y fecha. */
export const REPO_COMMITS = 'repo_commits';

export const REPO_COMMITS_TOOL: ModelTool = {
  type: 'function',
  function: {
    name: REPO_COMMITS,
    description:
      'Últimos cambios (commits) de un repositorio: fecha, autor y mensaje. Úsala para «qué cambió hoy/esta semana en el repo X», «quién hizo el último cambio» o «qué se integró». Para los cambios de una HU usa hu_changes.',
    parameters: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Nombre del repo, parte del nombre o URL.' },
        branch: { type: 'string', description: 'Rama; por defecto, la principal.' },
      },
      required: ['repo'],
    },
  },
} as unknown as ModelTool;

/** Qué cambió una HU: PRs, ramas y archivos. Es el punto de partida de cualquier pregunta de código de una HU. */
export const HU_CHANGES = 'hu_changes';

export const HU_CHANGES_TOOL: ModelTool = {
  type: 'function',
  function: {
    name: HU_CHANGES,
    description:
      'Lista lo que cambió una HU en el código: repositorios, PRs (con su estado y rama destino), ramas sin PR y archivos modificados. Úsala PRIMERO en toda pregunta de código, PRs o cumplimiento de una HU; los PRs están en GitHub y no aparecen como relaciones del work item. Con repo y contains filtra los archivos cuando son muchos.',
    parameters: {
      type: 'object',
      properties: {
        work_item_id: { type: 'string', description: 'Id de la HU (por defecto, la de la conversación).' },
        repo: { type: 'string', description: 'Solo este repositorio (nombre o parte).' },
        contains: { type: 'string', description: 'Solo archivos cuya ruta tenga este texto.' },
      },
    },
  },
} as unknown as ModelTool;

export function isCodeTool(name: string): boolean {
  return [OPEN_REPO, REPO_COMMITS, HU_CHANGES].includes(name) || HU_AGENT_CODE_TOOL_NAMES.has(name);
}

/** Archivos leídos por una herramienta de código (para las fuentes de la respuesta). */
export function codeSources(name: string, args: Record<string, unknown>): string[] {
  const repo = typeof args['repo'] === 'string' && args['repo'] ? `${args['repo']}:` : '';
  if (name === 'read_files' && Array.isArray(args['files'])) {
    return (args['files'] as { repo?: unknown; path?: unknown }[])
      .map((file) => {
        const own = typeof file?.repo === 'string' && file.repo ? `${file.repo}:` : repo;
        return typeof file?.path === 'string' && file.path ? `${own}${file.path}` : '';
      })
      .filter(Boolean);
  }
  if (name === 'diff_file' && typeof args['path'] === 'string') return [`${repo}${args['path']} (diff)`];
  return [];
}
