import { HU_AGENT_CODE_TOOLS, HU_AGENT_CODE_TOOL_NAMES } from '../../../config/hu-agent-prompts.config';
import type { ModelTool } from '../../agent-kit/tool-definition';

/**
 * Dominio `codigo`: las mismas herramientas de lectura de código del agente HU (search_code,
 * read_files, search_app, list_files, diff_file). Las ejecuta `CodeAgentRunner` tal cual, por eso
 * se declaran con su JSON Schema original y no con zod.
 */
export const CODE_DOMAIN = 'codigo';

export const CODE_MODEL_TOOLS = HU_AGENT_CODE_TOOLS as unknown as ModelTool[];

export function isCodeTool(name: string): boolean {
  return HU_AGENT_CODE_TOOL_NAMES.has(name);
}

/** Archivos leídos por una herramienta de código (para las fuentes de la respuesta). */
export function codeSources(name: string, args: Record<string, unknown>): string[] {
  const repo = typeof args['repo'] === 'string' && args['repo'] ? `${args['repo']}:` : '';
  if (name === 'read_files' && Array.isArray(args['files'])) {
    return (args['files'] as { path?: unknown }[])
      .map((file) => (typeof file?.path === 'string' && file.path ? `${repo}${file.path}` : ''))
      .filter(Boolean);
  }
  if (name === 'diff_file' && typeof args['path'] === 'string') return [`${repo}${args['path']} (diff)`];
  return [];
}
