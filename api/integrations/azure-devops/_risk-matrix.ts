/**
 * Puente con la "Herramienta Matriz de Riesgos" (pestaña Riesgos del plan en Azure DevOps).
 *
 * La extensión guarda los riesgos en su propio servicio. Para crearlos desde la app hacen falta
 * dos variables de entorno en Vercel, que solo existen del lado del servidor:
 *   - RISK_MATRIX_API_KEY  clave autorizada para esta app por el equipo dueño de la extensión
 *   - RISK_MATRIX_BASE_URL opcional; por defecto el servicio de producción de la extensión
 * Sin la clave, el endpoint responde 501 y el agente sigue con el respaldo de copiar y pegar.
 */
import { VercelRequest, VercelResponse } from '@vercel/node';
import { ApiError, getAuthenticatedUser } from './_shared';

const DEFAULT_BASE_URL = 'https://ingenieriati-ext-pdn.apps.bancolombia.com/risk-matrix';
const TIMEOUT_MS = 15000;
const MAX_RISKS = 10;
const MAX_SCENARIOS = 30;
const MAX_TEXT = 4000;

export interface RiskMatrixScenario {
  uid: string;
  description: string;
  type_of_scenario: string;
}

export interface RiskMatrixPayload {
  id_riesgo: string;
  fecha_identificacion_riesgo: string;
  nombre_responsable: string;
  descripcion: string;
  escenarios_positivos_unidos: string;
  escenarios_negativos_unidos: string;
  codigo_aplicacion: string;
  repository_name: string;
  id_testplan: string;
  escenarios_positivos: RiskMatrixScenario[];
  escenarios_negativos: RiskMatrixScenario[];
  clasificacion_riesgo: string;
  repository_table: string;
}

const text = (value: unknown, max = MAX_TEXT): string =>
  String(value ?? '')
    .trim()
    .slice(0, max);

function sanitizeScenarios(raw: unknown): RiskMatrixScenario[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, MAX_SCENARIOS)
    .map((s: any) => ({
      uid: text(s?.uid, 64),
      description: text(s?.description, 1000),
      type_of_scenario: text(s?.type_of_scenario, 40) || 'Manual',
    }))
    .filter((s) => s.uid && s.description);
}

/** Valida y recorta lo que manda el cliente. Devuelve null si algo obligatorio falta. */
export function sanitizeRiskPayload(raw: any, planId: string): RiskMatrixPayload | null {
  const payload: RiskMatrixPayload = {
    id_riesgo: text(raw?.id_riesgo, 20),
    fecha_identificacion_riesgo: text(raw?.fecha_identificacion_riesgo, 12),
    nombre_responsable: text(raw?.nombre_responsable, 120),
    descripcion: text(raw?.descripcion),
    escenarios_positivos_unidos: text(raw?.escenarios_positivos_unidos),
    escenarios_negativos_unidos: text(raw?.escenarios_negativos_unidos),
    codigo_aplicacion: text(raw?.codigo_aplicacion, 40),
    repository_name: text(raw?.repository_name, 120),
    id_testplan: text(raw?.id_testplan, 20),
    escenarios_positivos: sanitizeScenarios(raw?.escenarios_positivos),
    escenarios_negativos: sanitizeScenarios(raw?.escenarios_negativos),
    clasificacion_riesgo: text(raw?.clasificacion_riesgo, 20),
    repository_table: text(raw?.repository_table, 120),
  };
  const valid =
    /^\d{1,20}$/.test(payload.id_riesgo) &&
    /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(payload.fecha_identificacion_riesgo) &&
    payload.id_testplan === planId &&
    !!payload.descripcion &&
    !!payload.codigo_aplicacion &&
    !!payload.nombre_responsable &&
    ['Alto', 'Medio', 'Bajo'].includes(payload.clasificacion_riesgo);
  return valid ? payload : null;
}

async function callService(
  baseUrl: string,
  apiKey: string,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<{ status: number; data: any }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'x-api-key': apiKey,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    let data: any = null;
    try {
      data = await response.json();
    } catch {
      /* sin cuerpo */
    }
    return { status: response.status, data };
  } catch (error: any) {
    const reason = error?.name === 'AbortError' ? 'no respondió a tiempo' : 'no es alcanzable desde el servidor';
    throw new ApiError(502, `El servicio de la Matriz de Riesgos ${reason}.`);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * POST /api/integrations/azure-devops/work-items?workItemId=:planId&action=risk-matrix
 * Body: { risks: RiskMatrixPayload[] }. Crea solo los riesgos cuya descripción no exista ya en el plan.
 */
export async function handleRiskMatrix(req: VercelRequest, res: VercelResponse, planId: string): Promise<void> {
  await getAuthenticatedUser(req.headers);

  const apiKey = (process.env['RISK_MATRIX_API_KEY'] || '').trim();
  if (!apiKey) {
    res
      .status(501)
      .json({
        code: 'RISK_MATRIX_NOT_CONFIGURED',
        message: 'La integración con la Matriz de Riesgos no está configurada (falta RISK_MATRIX_API_KEY en Vercel).',
      });
    return;
  }
  const baseUrl = ((process.env['RISK_MATRIX_BASE_URL'] || '').trim() || DEFAULT_BASE_URL).replace(/\/+$/, '');
  if (!/^https:\/\//i.test(baseUrl)) throw new ApiError(500, 'RISK_MATRIX_BASE_URL debe usar https.');
  if (!/^\d+$/.test(planId)) throw new ApiError(400, 'El ID del plan debe ser numérico.');

  const rawRisks = Array.isArray(req.body?.risks) ? req.body.risks : [];
  if (!rawRisks.length || rawRisks.length > MAX_RISKS) throw new ApiError(400, `Envía entre 1 y ${MAX_RISKS} riesgos.`);
  const risks = rawRisks.map((r: unknown) => sanitizeRiskPayload(r, planId));
  if (risks.some((r: RiskMatrixPayload | null) => !r))
    throw new ApiError(400, 'Hay riesgos con datos incompletos o inválidos.');

  const existing = await callService(baseUrl, apiKey, 'GET', `/testplan/riesgos/${encodeURIComponent(planId)}`);
  if (existing.status === 401 || existing.status === 403)
    throw new ApiError(424, 'La Matriz de Riesgos rechazó la clave configurada.');
  const already = new Set<string>(
    (Array.isArray(existing.data) ? existing.data : []).map((r: any) => text(r?.descripcion).toLowerCase()),
  );

  const created: string[] = [];
  const skipped: string[] = [];
  for (const risk of risks as RiskMatrixPayload[]) {
    if (already.has(risk.descripcion.toLowerCase())) {
      skipped.push(risk.id_riesgo);
      continue;
    }
    // La extensión registra primero el riesgo en la aplicación y luego lo asocia al plan.
    const { repository_name: _omit, ...appBody } = risk;
    const app = await callService(baseUrl, apiKey, 'POST', '/testplan/aplicacion', appBody);
    if (app.status >= 300)
      throw new ApiError(502, `La Matriz de Riesgos respondió ${app.status} al registrar el riesgo en la aplicación.`);
    const plan = await callService(baseUrl, apiKey, 'POST', '/testplan/riesgos', risk);
    if (plan.status >= 300)
      throw new ApiError(502, `La Matriz de Riesgos respondió ${plan.status} al asociar el riesgo al plan.`);
    created.push(risk.id_riesgo);
  }

  res.status(200).json({ created, skipped });
}
