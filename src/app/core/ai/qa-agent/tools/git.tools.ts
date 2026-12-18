import { z } from 'zod';
import { defineTool, type ToolDefinition } from '../../agent-kit/tool-definition';
import type { QaGitChange, QaToolContext } from '../qa-agent.models';
import { PIPELINES_DOMAIN } from './pipeline.tools';

/**
 * Git en Azure Repos (dominio `pipelines`): crear una rama feature/*, hacer un commit en ella y
 * abrir un pull request (en borrador por defecto). Son acciones peligrosas: piden aprobación y
 * una segunda confirmación, y el backend vuelve a exigir ramas feature/*.
 */

const FEATURE = /^feature\/[A-Za-z0-9][A-Za-z0-9._\-/]{0,150}$/;
const featureBranch = z
  .string()
  .trim()
  .transform((v) => v.replace(/^refs\/heads\//, ''))
  .refine((v) => FEATURE.test(v) && !v.includes('..') && !v.endsWith('/'), {
    message: 'Solo ramas feature/* (por ejemplo feature/12345_ajuste-pipeline).',
  });
const project = z.string().trim().min(1).max(64).describe('Proyecto de Azure DevOps');
const repository = z.string().trim().min(1).max(100).describe('Nombre del repositorio');

export const createBranch = defineTool({
  name: 'create_branch',
  description:
    'Crea una rama feature/* en un repositorio de Azure Repos a partir de otra rama (por defecto, la principal). Solo ramas feature/*. Acción peligrosa: pide doble confirmación.',
  kind: 'danger',
  domain: PIPELINES_DOMAIN,
  schema: z.object({
    project,
    repository,
    name: featureBranch.describe('Rama nueva, feature/…'),
    from: z.string().trim().max(200).optional().describe('Rama base (por defecto, la principal del repo)'),
  }),
  argLabels: { project: 'Proyecto', repository: 'Repositorio', name: 'Rama nueva', from: 'Desde' },
  title: (args) => `Crear la rama ${args.name} en ${args.repository}`,
  run: async (args, ctx: QaToolContext) => {
    const r = await ctx.azureWrite.createBranch(args);
    return { ok: true, data: `Rama ${r.branch} creada desde ${r.from} (commit ${r.commit.slice(0, 8)}).` };
  },
});

const change = z.object({
  path: z.string().trim().min(2).max(400).describe('Ruta en el repo, empieza con "/"'),
  change_type: z.enum(['add', 'edit', 'delete']),
  content: z.string().max(200_000).optional().describe('Contenido COMPLETO nuevo del archivo (no un diff)'),
});

function toChanges(changes: z.infer<typeof change>[]): QaGitChange[] {
  return changes.map((c) => ({
    path: c.path,
    changeType: c.change_type,
    ...(c.change_type === 'delete' ? {} : { content: c.content ?? '' }),
  }));
}

function changeList(changes: z.infer<typeof change>[]): string {
  const verb = { add: '+ nuevo', edit: '~ cambia', delete: '− borra' } as const;
  return changes
    .map(
      (c) =>
        `${verb[c.change_type]} ${c.path}${c.content !== undefined ? ` (${c.content.split('\n').length} líneas)` : ''}`,
    )
    .join('\n');
}

/** Primeras líneas del contenido para revisarlo en la tarjeta. */
function excerpt(content: string, maxLines = 60): string {
  const lines = content.split('\n');
  return lines.length > maxLines
    ? `${lines.slice(0, maxLines).join('\n')}\n…(${lines.length - maxLines} líneas más)`
    : content;
}

export const commitChanges = defineTool({
  name: 'commit_changes',
  description:
    'Hace un commit en una rama feature/* existente con archivos nuevos, cambiados o borrados (contenido completo de cada archivo; lee antes el original con read_repo_file). Máximo 20 archivos. Acción peligrosa: pide doble confirmación.',
  kind: 'danger',
  domain: PIPELINES_DOMAIN,
  schema: z.object({
    project,
    repository,
    branch: featureBranch.describe('Rama feature/… donde se hace el commit'),
    message: z.string().trim().min(3).max(1000).describe('Mensaje del commit'),
    changes: z.array(change).min(1).max(20),
  }),
  argLabels: {
    project: 'Proyecto',
    repository: 'Repositorio',
    branch: 'Rama',
    message: 'Mensaje',
    changes: 'Archivos (contenido)',
  },
  hiddenArgs: ['changes'],
  title: (args) => `Commit en ${args.branch} (${args.changes.length} archivo${args.changes.length === 1 ? '' : 's'})`,
  preview: async (args) => [
    { label: 'Archivos', value: changeList(args.changes) },
    ...args.changes
      .filter((c) => c.change_type !== 'delete' && c.content !== undefined)
      .map((c) => ({ label: `Contenido de ${c.path}`, value: excerpt(c.content!) })),
  ],
  run: async (args, ctx: QaToolContext) => {
    if (args.changes.some((c) => c.change_type !== 'delete' && c.content === undefined)) {
      return { ok: false, error: 'Cada archivo nuevo o cambiado necesita su contenido completo.' };
    }
    const r = await ctx.azureWrite.pushChanges({
      project: args.project,
      repository: args.repository,
      branch: args.branch,
      message: args.message,
      changes: toChanges(args.changes),
    });
    return { ok: true, data: `Commit ${r.commit?.slice(0, 8) ?? ''} en ${r.branch} con ${r.files} archivo(s).` };
  },
});

export const createPullRequest = defineTool({
  name: 'create_pull_request',
  description:
    'Abre un pull request desde una rama feature/* hacia la rama destino (por defecto, la principal). Se crea en borrador salvo que el usuario pida lo contrario. No aprueba ni completa PRs. Acción peligrosa: pide doble confirmación.',
  kind: 'danger',
  domain: PIPELINES_DOMAIN,
  schema: z.object({
    project,
    repository,
    source: featureBranch.describe('Rama origen feature/…'),
    target: z.string().trim().max(200).optional().describe('Rama destino (por defecto, la principal)'),
    title: z.string().trim().min(3).max(400),
    description: z.string().trim().max(4000).optional(),
    draft: z.boolean().optional().describe('Borrador (true por defecto)'),
  }),
  argLabels: {
    project: 'Proyecto',
    repository: 'Repositorio',
    source: 'Desde',
    target: 'Hacia',
    title: 'Título',
    description: 'Descripción',
    draft: 'Borrador',
  },
  title: (args) => `Abrir PR ${args.source} → ${args.target || 'rama principal'}`,
  run: async (args, ctx: QaToolContext) => {
    const r = await ctx.azureWrite.createPullRequest({ ...args, draft: args.draft ?? true });
    return {
      ok: true,
      data: `PR ${r.id} abierto${r.draft ? ' en borrador' : ''}: ${r.source} → ${r.target}.${r.url ? ` ${r.url}` : ''}`,
    };
  },
});

export const GIT_TOOLS = [createBranch, commitChanges, createPullRequest] as unknown as ToolDefinition<
  z.ZodType,
  QaToolContext
>[];
