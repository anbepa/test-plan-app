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
import { ATTACHMENT_TOOLS } from './tools/attachment.tools';

/** Registro de herramientas del Agente de QA y reglas del nodo `route`. */

export function createQaToolRegistry(): ToolRegistry<QaToolContext> {
  return new ToolRegistry<QaToolContext>().register(
    ...COMMON_TOOLS,
    ...ATTACHMENT_TOOLS,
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
      /(\btest ?runs?\b|\bejecuciones\b(?! del? (los |el )?(pipelines?|releases?))|\bejecuci[oó]n(es)? manual(es)?|\bresultados? de (la )?(ejecuci[oó]n|prueba)|\bevidencias?\b|\bserenity\b|\bmarca(r)? (el |los )?(cp|escenario|resultado))/i,
  },
  {
    domain: PIPELINES_DOMAIN,
    pattern:
      /(_build|\brepos?(itorios?)?\b[^.\n]{0,90}\bazure\b|\bazure repos\b|\bfeature\/|\bramas?\b|\bcommits?\b|\bpipelines?\b|\bbuilds?\b|\bejecuci[oó]n(es)? del pipeline|\bstages?\b|\byaml\b|\bdefinitionId\b|\bbuildId\b)/i,
  },
  {
    domain: CODE_DOMAIN,
    pattern:
      /\b(diagramas?|c[oó]digo|archivo|clase|m[eé]todo|funci[oó]n|endpoints?|repositorios?|repos?|pr|pull request|diff|query|consulta sql|github|[A-Za-z]{1,6}\d{4,}_\w+)\b/i,
  },
  {
    domain: 'azure',
    pattern:
      /\b(azure|devops|work ?items?|test ?plans?|suites?|bugs?|tareas?|iteraci[oó]n(es)?|sprints?|matriz de riesgos)\b/i,
  },
  {
    domain: 'plan',
    pattern: /\b(plan(es)?|plan de pruebas?|escenarios?|cp ?\d+|casos? de prueba|pasos|criterios?)\b/i,
  },
];

/** Preguntas que piden una conclusión (qué falta probar, riesgo de salir): ninguna fuente sola la responde. */
const BROAD_QUESTION =
  /(\bfaltan? (por |de )?(pro[bv]ar|validar|cubrir|ejecutar)|\bqu[eé] (me |nos |le )?falta\b|\briesgos? (de|al|para|que|tiene|hay)\b(?!.*\bmatriz)|\bsalir a (producci[oó]n|prod|pdn)\b|\blist[ao]s? para (producci[oó]n|salir|liberar|pasar|cerrar)\b|\bsin (pro[bv]ar|cubrir|ejecutar)\b)/i;
const RISK_DOCUMENT = /\b(matriz|estrategia) de riesgos?\b|\briesgos? (del?|en|tiene) (el |ese |este |mi )?plan\b/i;
/** "Propón el escenario que falta": pide algo puntual, no una conclusión. */
const MISSING_ITEM =
  /\b(escenarios?|casos?|pasos?|criterios?|pruebas?|datos?|cp) que (me |nos |le |les )?faltan?\b(?! (por|de)\b)/i;
/** "Avance de la ejecución: qué pasó, qué falló y qué falta" lo responde la propia ejecución. */
const RUN_PROGRESS =
  /\b(avance|estado|resultados?|c[oó]mo (va|qued[oó]))(?![a-záéíóú]).{0,30}\b(ejecuci[oó]n|test run|tr-\w+)/i;
const RELEASE_DECISION = /\b(producci[oó]n|prod|pdn|riesgos?|liberar|cerrar)\b/i;

export function isBroadQuestion(question: string): boolean {
  const specific = RUN_PROGRESS.test(question) || MISSING_ITEM.test(question);
  if (specific && !RELEASE_DECISION.test(question)) return false;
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
  return found.length ? found.slice(0, QA_AGENT_BUDGET.maxDomains + 1) : null;
}

/** Normaliza una lista de dominios pedida por el modelo (sin repetidos, solo conocidos). */
export function cleanDomains(domains: readonly unknown[], max: number = QA_AGENT_BUDGET.maxDomains + 1): string[] {
  return Array.from(new Set(domains.map(String).filter((d) => QA_DOMAINS.includes(d)))).slice(0, max);
}

/** Palabras justo antes de un número que dicen que NO es una HU (pipeline 42727, NIT 800…, factura 9001…). */
const NOT_WORK_ITEM =
  /(pipelines?|builds?|releases?(-\d+)?|definici[oó]n|definition_?id|build_?id|release_?id|corrida|log|nit|facturas?|radicados?|cuentas?|c[eé]dula|documento|cliente|monto|valor|saldo|puerto)\s*(n[uú]mero|n[°ºo]\.?|id|#)?\s*[:=#«"']*\s*$/i;
const WORK_ITEM =
  /(?:^|[^a-záéíóúñ])(?:hu|us|user story|historia|work ?item|bug|tarea|task|feature|[eé]pica)s?[\s#:_-]*(?:de usuario\s*)?(\d{5,10})(?!\d)/i;

/**
 * Id del work item mencionado en el pedido (5 a 10 dígitos): la HU activa de la conversación. Un número
 * nombrado como HU gana; de los demás se descartan los de pipelines, facturas, fechas, etc.
 */
export function mentionedWorkItemId(text: string): number | undefined {
  const named = WORK_ITEM.exec(text);
  if (named) return Number(named[1]);
  for (const match of text.matchAll(/(^|[^\w./-])(\d{5,10})(?![\w/-]|\.\d)/g)) {
    const [, before, number] = match;
    const isDate = /^20\d{2}(0[1-9]|1[0-2])([0-2]\d|3[01])$/.test(number);
    if (!isDate && !NOT_WORK_ITEM.test(text.slice(0, match.index) + before)) return Number(number);
  }
  return undefined;
}
