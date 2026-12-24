import { Injectable } from '@angular/core';
import type { AgentPrompt } from '@domain/models/agent-prompts/agent-prompt.model';
import { AgentPromptsService } from './agent-prompts.service';

const NO_CHANGES =
  'Usa nombres reales del código y marca "(no verificado)" lo que no confirmes (triggers, jobs, contenido de vistas, otros sistemas). No propongas cambios a la matriz.';

/** Los 4 prompts con los que arranca cada usuario (y los que restaura "Restaurar predeterminados"). */
export const DEFAULT_HU_AGENT_PROMPTS: AgentPrompt[] = [
  {
    id: 'default-e2e',
    label: 'Flujo E2E y datos desde cero',
    text: [
      'Necesito entender esta HU de punta a punta (E2E) para preparar la data desde cero y probarla. Respóndeme con diagramas, sin tablas.',
      'Revisa el código (los PR de la HU y, si algo queda fuera, el índice del aplicativo) y arma:',
      '1. Mapa E2E (flowchart TD): desde la pantalla o el archivo de entrada, un subgraph por servicio, hasta el estado final. Tablas y vistas como cilindros, con flechas "lee" y "INSERT/UPDATE/DELETE" hacia ellas.',
      '2. Camino de los datos (sequenceDiagram con autonumber): Pantalla → servicios → BD, con cada SELECT, INSERT, UPDATE o DELETE (tabla y campos clave), el estado que deja (Note) y los caminos de error con alt.',
      '3. Receta de datos desde cero (flowchart TD numerado 1 → 2 → 3…, de arriba hacia abajo): en qué orden debe existir la data previa (catálogos, cliente, radicado, facturas, configuraciones…), en qué tabla y qué campo = valor exige el código para pasar cada validación. Debajo, un solo bloque sql con el query para encontrar o verificar cada paso en QA (comentario -- 1., -- 2.…).',
      '4. Dónde queda cada resultado (flowchart LR): de la entrada a cada camino (éxito en verde, cada error en rojo) y la tabla, campos y estado donde queda. Debajo, un bloque sql con el query para verificar cada camino.',
      NO_CHANGES,
    ].join('\n'),
  },
  {
    id: 'default-validations',
    label: 'Diagrama de validaciones',
    text: [
      'Revisa el código de esta HU y dame un diagrama de flujo (flowchart TD), sin tablas, con cada validación que se hace al dato (por fila, factura o registro) en orden.',
      'Cada validación es un rombo con la condición real y el campo que revisa; si pasa sigue a la siguiente; si falla va a un nodo rojo con la tabla, el estado y el mensaje exacto.',
      'En la flecha de cada camino pon el escenario de la matriz que lo cubre (CP…); si ningún escenario lo cubre, márcalo en amarillo "sin escenario".',
      'Debajo, en 2-3 líneas: qué caminos quedan sin escenario.',
      NO_CHANGES,
    ].join('\n'),
  },
  {
    id: 'default-explain',
    label: 'Explicar + queries',
    text: [
      'Explícame esta HU breve y directo, como a un funcional que no conoce el sistema: qué hace por cada criterio de aceptación.',
      'Por cada ítem dame el query SQL literal del código que lo implementa (en bloque sql) con su fuente archivo:línea. Si un ítem no tiene query, dilo.',
    ].join('\n'),
  },
  {
    id: 'default-clean-data',
    label: 'Quitar data de prueba',
    text:
      'Sin cambiar la lógica de los escenarios, quita la data de prueba (radicados, NIT, nombres, números de factura, fechas, ' +
      'plantillas, celdas y filas) de las precondiciones y de los pasos de todos los escenarios, para dejarlos más directos. ' +
      'No toques títulos ni resultados esperados. Déjalo como propuesta.',
  },
];

/** Prompts del agente de la HU: los botones de su chat en «Ver escenarios de prueba». */
@Injectable({ providedIn: 'root' })
export class HuAgentPromptsService extends AgentPromptsService {
  constructor() {
    super('hu', DEFAULT_HU_AGENT_PROMPTS);
  }
}
