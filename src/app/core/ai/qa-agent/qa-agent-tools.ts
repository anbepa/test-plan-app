import { ToolRegistry } from '../agent-kit/tool-definition';
import { QA_AGENT_BUDGET, QA_AGENT_DOMAINS } from '../../config/qa-agent-prompts.config';
import type { QaToolContext } from './qa-agent.models';
import { AZURE_READ_TOOLS } from './tools/azure.tools';
import { AZURE_WRITE_TOOLS } from './tools/azure-write.tools';
import { AZURE_EXPLORE_TOOLS } from './tools/azure-explore.tools';
import { PIPELINE_TOOLS, PIPELINES_DOMAIN } from './tools/pipeline.tools';
import { GIT_TOOLS } from './tools/git.tools';
import { CODE_DOMAIN } from './tools/code.tools';
import { COMMON_TOOLS } from './tools/common.tools';
import { PLAN_READ_TOOLS } from './tools/plan.tools';
import { SCENARIO_TOOLS } from './tools/scenario.tools';
import { PLAN_DESK_TOOLS } from './tools/plan-desk.tools';
import { EXECUTION_DOMAIN, EXECUTION_TOOLS } from './tools/execution.tools';
import { AUTOMATION_DOMAIN, AUTOMATION_TOOLS } from './tools/automation.tools';

/** Registro de herramientas del Agente de QA y reglas del nodo `route`. */

export function createQaToolRegistry(): ToolRegistry<QaToolContext> {
  return new ToolRegistry<QaToolContext>().register(
    ...COMMON_TOOLS,
    ...AZURE_READ_TOOLS,
    ...AZURE_WRITE_TOOLS,
    ...AZURE_EXPLORE_TOOLS,
    ...PIPELINE_TOOLS,
    ...GIT_TOOLS,
    ...PLAN_READ_TOOLS,
    ...SCENARIO_TOOLS,
    ...PLAN_DESK_TOOLS,
    ...EXECUTION_TOOLS,
    ...AUTOMATION_TOOLS,
  );
}

export const QA_DOMAINS = Object.keys(QA_AGENT_DOMAINS);

/** Palabras clave → dominio. El orden importa solo para desempatar (el primero gana). */
const KEYWORD_RULES: { domain: string; pattern: RegExp }[] = [
  {
    domain: AUTOMATION_DOMAIN,
    pattern:
      /(automatiz|\bscreenplay\b|\bcucumber\b|\bgherkin\b|\.feature\b|\bstep ?def|\bestabilizaci[oó]n\b|\brunners?\b|serenity bdd|\bborrador\b|_automation|\bfrom_draft\b|\bsemilla\b|\bhooks?\b|@before|@after)/i,
  },
  {
    domain: EXECUTION_DOMAIN,
    pattern:
      /(\btest ?runs?\b|\bejecuci[oó]n(es)? manual(es)?|\bresultados? de (la )?(ejecuci[oó]n|prueba)|\bevidencias?\b|\bserenity\b|\bmarca(r)? (el |los )?(cp|escenario|resultado))/i,
  },
  {
    domain: PIPELINES_DOMAIN,
    pattern:
      /(_build|\bfeature\/|\bramas?\b|\bcommits?\b|\bpipelines?\b|\bbuilds?\b|\bejecuci[oó]n(es)? del pipeline|\bstages?\b|\byaml\b|\bdefinitionId\b|\bbuildId\b)/i,
  },
  {
    domain: CODE_DOMAIN,
    pattern:
      /\b(c[oó]digo|archivo|clase|m[eé]todo|funci[oó]n|endpoints?|repositorios?|repos?|pr|pull request|diff|query|consulta sql|github|[A-Za-z]{1,6}\d{4,}_\w+)\b/i,
  },
  {
    domain: 'azure',
    pattern:
      /\b(azure|devops|work ?items?|test ?plans?|suites?|bugs?|tareas?|iteraci[oó]n|sprint|matriz de riesgos)\b/i,
  },
  {
    domain: 'plan',
    pattern: /\b(plan(es)?|plan de pruebas?|escenarios?|cp ?\d+|casos? de prueba|pasos|criterios?)\b/i,
  },
];

/** Preguntas que piden una conclusión (qué falta probar, riesgo de salir): ninguna fuente sola la responde. */
const BROAD_QUESTION =
  /(\bfaltan? (por |de )?(probar|validar|cubrir|ejecutar)|\bqu[eé] (me |nos |le )?falta\b|\briesgos? (de|al|para|que|tiene|hay)\b(?!.*\bmatriz)|\bsalir a (producci[oó]n|prod|pdn)\b|\blist[ao]s? para (producci[oó]n|salir|liberar|pasar|cerrar)\b|\bsin (probar|cubrir)\b)/i;
const RISK_DOCUMENT = /\b(matriz|estrategia) de riesgos?\b/i;

export function isBroadQuestion(question: string): boolean {
  return BROAD_QUESTION.test(question) && !RISK_DOCUMENT.test(question);
}

/** Dominios de una pregunta amplia: la HU, los planes de la app, las ejecuciones y el código. */
const BROAD_DOMAINS = ['azure', 'plan', EXECUTION_DOMAIN, CODE_DOMAIN];

/**
 * Elige dominios sin llamar al modelo. Devuelve null si no hay ninguna pista (entonces el nodo
 * route hace una llamada corta con select_domains).
 */
export function routeByKeywords(question: string): string[] | null {
  if (isBroadQuestion(question)) return BROAD_DOMAINS;
  const found = KEYWORD_RULES.filter((rule) => rule.pattern.test(question)).map((rule) => rule.domain);
  // "plan" a secas suele ser el de la app; si además nombra Azure/Test Plan, ambos dominios.
  return found.length ? found.slice(0, QA_AGENT_BUDGET.maxDomains) : null;
}

/** Normaliza una lista de dominios pedida por el modelo (sin repetidos, solo conocidos). */
export function cleanDomains(domains: readonly unknown[], max: number = QA_AGENT_BUDGET.maxDomains + 1): string[] {
  return Array.from(new Set(domains.map(String).filter((d) => QA_DOMAINS.includes(d)))).slice(0, max);
}

/** Id de work item mencionado en el pedido (5 a 10 dígitos), para abrir el código de esa HU. */
export function mentionedWorkItemId(text: string): number | undefined {
  const match = /\b(\d{5,10})\b/.exec(text);
  return match ? Number(match[1]) : undefined;
}
