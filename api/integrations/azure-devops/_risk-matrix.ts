/**
 * Puente con la "Herramienta Matriz de Riesgos" (pestaña Riesgos del plan en Azure DevOps).
 *
 * La extensión guarda los riesgos en su propio servicio. Para crearlos desde la app hacen falta
 * dos variables de entorno en Vercel, que solo existen del lado del servidor:
 *   - RISK_MATRIX_API_KEY  clave autorizada para esta app por el equipo dueño de la extensión
 *   - RISK_MATRIX_BASE_URL opcional; por defecto el servicio de producción de la extensión
 * Sin la clave, el endpoint responde 501 y el agente sigue con el respaldo de copiar y pegar.
 */
import type { RiskMatrixDeps } from '../../_usecases/risk-matrix';

const DEFAULT_BASE_URL = 'https://ingenieriati-ext-pdn.apps.bancolombia.com/risk-matrix';

export {
  type RiskMatrixPayload,
  type RiskMatrixScenario,
  sanitizeRiskPayload,
  uploadRisks,
} from '../../_usecases/risk-matrix';

/** Configuración del servicio (variables de entorno) y la red del servidor. */
export function riskMatrixDeps(): RiskMatrixDeps {
  return {
    fetch: (input, init) => fetch(input, init),
    apiKey: (process.env['RISK_MATRIX_API_KEY'] || '').trim(),
    baseUrl: ((process.env['RISK_MATRIX_BASE_URL'] || '').trim() || DEFAULT_BASE_URL).replace(/\/+$/, ''),
  };
}
