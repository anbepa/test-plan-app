import { z } from 'zod';
import { COMMON_DOMAIN, defineTool, type ToolDefinition } from '../../agent-kit/tool-definition';
import { QA_AGENT_DOMAINS } from '../../../config/qa-agent-prompts.config';
import type { QaToolContext } from '../qa-agent.models';

/**
 * Herramientas comunes (siempre disponibles). Su efecto lo aplica el grafo (cambian el estado),
 * por eso `run` solo confirma: el grafo las intercepta por nombre.
 */

const domainEnum = z.enum(Object.keys(QA_AGENT_DOMAINS) as [string, ...string[]]);
const ack = async () => ({ ok: true as const, data: 'ok' });

export const planTool = defineTool({
  name: 'plan',
  description: 'Planea los pasos antes de pedidos con varias partes (máximo 4 pasos cortos).',
  kind: 'read',
  domain: COMMON_DOMAIN,
  schema: z.object({ steps: z.array(z.string().trim().min(1).max(200)).min(1).max(4).describe('Pasos en orden') }),
  run: ack,
});

export const answerTool = defineTool({
  name: 'answer',
  description: 'Respuesta final para el usuario, en markdown. Cierra el turno.',
  kind: 'read',
  domain: COMMON_DOMAIN,
  schema: z.object({
    answer: z.string().describe('Respuesta completa en markdown'),
    sources: z
      .array(z.string().max(300))
      .max(20)
      .optional()
      .describe('Ids o rutas consultadas (work items, planes, archivos)'),
  }),
  run: ack,
});

export const switchDomainsTool = defineTool({
  name: 'switch_domains',
  description: `Cambia o agrega dominios de herramientas. Dominios: ${Object.entries(QA_AGENT_DOMAINS)
    .map(([key, text]) => `${key} = ${text}`)
    .join(' ')}`,
  kind: 'read',
  domain: COMMON_DOMAIN,
  schema: z.object({
    domains: z.array(domainEnum).min(1).max(3).describe('Dominios que necesitas'),
    work_item_id: z
      .union([z.number().int().positive(), z.string().regex(/^\d{1,10}$/)])
      .transform(Number)
      .optional()
      .describe('Id de la HU cuyo código quieres leer (dominio codigo)'),
  }),
  run: ack,
});

export const rememberTool = defineTool({
  name: 'remember',
  description: 'Guarda un hecho corto y verificado en el contexto de la conversación (plan, HU o pipeline activos).',
  kind: 'read',
  domain: COMMON_DOMAIN,
  schema: z.object({ fact: z.string().trim().min(1).max(400).describe('Hecho a recordar') }),
  run: ack,
});

/** Lo usa solo el nodo route cuando las palabras clave no alcanzan. */
export const selectDomainsTool = defineTool({
  name: 'select_domains',
  description: 'Elige los dominios de herramientas que necesita el pedido.',
  kind: 'read',
  domain: 'route',
  schema: z.object({ domains: z.array(domainEnum).min(1).max(2) }),
  run: ack,
});

export const COMMON_TOOLS: ToolDefinition<z.ZodType, QaToolContext>[] = [
  planTool,
  answerTool,
  switchDomainsTool,
  rememberTool,
] as ToolDefinition<z.ZodType, QaToolContext>[];

export const COMMON_TOOL_NAMES = new Set(COMMON_TOOLS.map((tool) => tool.name));
