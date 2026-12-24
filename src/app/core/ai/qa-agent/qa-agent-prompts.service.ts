import { Injectable } from '@angular/core';
import type { AgentPrompt } from '@domain/models/agent-prompts/agent-prompt.model';
import { AgentPromptsService } from '../agent-prompts.service';

/**
 * Los 10 prompts con los que arranca cada usuario en el Agente de QA, en el orden de trabajo de una HU.
 * Lo que va entre corchetes lo completa el usuario: el chat lo deja seleccionado para escribir encima.
 */
export const DEFAULT_QA_AGENT_PROMPTS: AgentPrompt[] = [
  {
    id: 'qa-sprint',
    label: 'Mis HU del sprint',
    text: '¿Qué HU tengo a mi cargo en el sprint actual de Azure? Dame número, título y estado, y di cuáles no tienen todavía un plan de pruebas en la app.',
  },
  {
    id: 'qa-plans',
    label: 'Planes de una HU',
    text: '¿Qué planes tengo de la HU [número de HU]? Dime cuántos escenarios tiene cada uno y el resultado de la ejecución más reciente.',
  },
  {
    id: 'qa-create-plan',
    label: 'Crear plan de pruebas',
    text: 'Crea el plan de pruebas de la HU [número de HU] con sus criterios y su código. Si ya tiene un plan, avísame antes de generar otro.',
  },
  {
    id: 'qa-scenario',
    label: 'Qué valida un escenario',
    text: '¿Qué valida el escenario [número de CP] del plan de la HU [número de HU]? Explícame los pasos, los datos que necesito y cómo sé que pasó.',
  },
  {
    id: 'qa-e2e',
    label: 'Escenario E2E',
    text: 'Arma un escenario de punta a punta (E2E) para la HU [número de HU]: precondiciones con los datos exactos, pasos, resultado esperado y cómo comprobarlo en la base de datos. Revisa el código y no guardes nada todavía.',
  },
  {
    id: 'qa-risks',
    label: 'Riesgos sin cubrir',
    text: 'Analiza la HU [número de HU]: ¿qué riesgos no cubren hoy los escenarios de su plan? Compruébalo en el código y propón hasta 5 escenarios nuevos, del más al menos crítico.',
  },
  {
    id: 'qa-diagram',
    label: 'Diagrama E2E',
    text: 'Dame el diagrama E2E de la HU [número de HU]: pantalla o archivo de entrada, servicios, tablas y estado final. Revisa el código y di con qué otros sistemas se comunica.',
  },
  {
    id: 'qa-code',
    label: 'Buscar en el código',
    text: 'Busca en el repositorio de [módulo o repositorio] cómo se genera [concepto o mensaje]. Dime el archivo y la línea, y qué condición lo activa.',
  },
  {
    id: 'qa-pipeline',
    label: 'Revisar un pipeline',
    text: '¿Cómo salió la última corrida del pipeline [número o enlace]? Si falló, dime la causa, la línea del log que lo muestra y qué hay que corregir.',
  },
  {
    id: 'qa-closing',
    label: 'Qué falta para cerrar',
    text: '¿Qué falta para cerrar las pruebas de la HU [número de HU]? Revisa su plan, las ejecuciones, las evidencias y los bugs abiertos, y dame la lista por prioridad.',
  },
];

/** Prompts del Agente de QA: los botones de su chat. */
@Injectable({ providedIn: 'root' })
export class QaAgentPromptsService extends AgentPromptsService {
  constructor() {
    super('qa', DEFAULT_QA_AGENT_PROMPTS);
  }
}
