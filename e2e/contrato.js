// Contrato de la API: qué responde cada ruta cuando la petición no trae una sesión válida.
// Sirve igual contra la API local, un preview o el backend futuro. No escribe datos ni usa usuarios.
// Uso: node e2e/contrato.js [url]      (por defecto http://localhost:3000)
const BASE = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const AZURE = '/api/integrations/azure-devops';
const CODE = '/api/integrations/code-agent';
const COPILOT = '/api/integrations/github-models';

const FALTA = 'No autorizado. Inicia sesión nuevamente.';
const VENCIDA = 'Sesión inválida o expirada. Inicia sesión nuevamente.';
const igual = (status, body) => ({ sinToken: [status, body], tokenMalo: [status, body] });

const SESION = { sinToken: [401, { message: FALTA }], tokenMalo: [401, { message: VENCIDA }] };
const SESION_SERENITY = { sinToken: [401, { error: FALTA }], tokenMalo: [401, { error: VENCIDA }] };
const SESION_IA = igual(401, { error: 'Unauthorized', userMessage: VENCIDA });
const METODO = igual(405, { message: 'Método no permitido.' });
const METODO_IA = igual(405, {
  error: 'Método no permitido. Solo se aceptan peticiones POST.',
  userMessage: 'Método no permitido',
});

const CASOS = [
  ['GET', `${AZURE}/connections`, SESION],
  ['POST', `${AZURE}/connections`, SESION],
  ['DELETE', `${AZURE}/connections`, SESION],
  ['PUT', `${AZURE}/connections`, METODO],
  ['POST', `${AZURE}/connections/validate`, SESION],
  ['GET', `${AZURE}/connections/validate`, METODO],
  ['POST', `${AZURE}/work-items/import`, SESION],
  ['GET', `${AZURE}/work-items/import`, METODO],
  ['GET', `${AZURE}/work-items/123`, SESION],
  ['GET', `${AZURE}/work-items/123/get-upload-config`, SESION],
  ['POST', `${AZURE}/work-items/123/attachments`, SESION],
  ['POST', `${AZURE}/work-items/123/risk-matrix`, SESION],
  ['POST', `${AZURE}/work-items/123/upload-evidence`, SESION],
  ['PATCH', `${AZURE}/work-items/123/link-attachment`, SESION],
  ['PATCH', `${AZURE}/work-items/123/update-fields`, SESION],
  ['DELETE', `${AZURE}/work-items/123`, METODO],
  ['GET', `${AZURE}/devops/work-items`, SESION],
  ['GET', `${AZURE}/devops/no-existe`, SESION],
  ['DELETE', `${AZURE}/devops/work-items/1`, SESION],
  ['GET', `${CODE}/projects`, SESION],
  ['POST', `${CODE}/tree`, SESION],
  ['PUT', `${CODE}/tree`, METODO],
  ['DELETE', `${CODE}/github/connection`, SESION],
  ['GET', `${COPILOT}/connections`, SESION],
  ['PUT', `${COPILOT}/connections`, METODO],
  ['GET', `${COPILOT}/models`, SESION],
  ['POST', `${COPILOT}/chat`, SESION],
  ['GET', `${COPILOT}/chat`, METODO],
  ['POST', `${COPILOT}/device/start`, SESION],
  ['POST', `${COPILOT}/device/poll`, SESION],
  ['GET', `${COPILOT}/no-existe`, igual(404, { message: 'Recurso de GitHub Models no encontrado.' })],
  ['POST', '/api/deepseek-proxy', SESION_IA],
  ['GET', '/api/deepseek-proxy', METODO_IA],
  ['POST', '/api/gemini-proxy', SESION_IA],
  ['GET', '/api/gemini-proxy', METODO_IA],
  ['GET', '/api/serenity-report-azure', SESION_SERENITY],
  ['POST', '/api/serenity-report-azure', SESION_SERENITY],
  ['GET', '/api/serenity-report-azure?action=sign', SESION_SERENITY],
  ['PUT', '/api/serenity-report-azure', igual(405, { error: 'Method not allowed.' })],
];

async function probar([metodo, ruta, esperado], tipo) {
  const headers = { 'content-type': 'application/json' };
  if (tipo === 'tokenMalo') headers.authorization = 'Bearer token-invalido';
  const body = metodo === 'GET' || metodo === 'DELETE' ? undefined : '{}';
  let obtenido;
  try {
    const respuesta = await fetch(BASE + ruta, { method: metodo, headers, body });
    obtenido = [respuesta.status, JSON.parse(await respuesta.text())];
  } catch (error) {
    obtenido = [0, { fallo: error.message }];
  }
  const ok = JSON.stringify(obtenido) === JSON.stringify(esperado[tipo]);
  if (!ok) {
    console.log(`FALLA ${metodo} ${ruta} (${tipo})`);
    console.log(`  esperado ${JSON.stringify(esperado[tipo])}\n  obtenido ${JSON.stringify(obtenido)}`);
  }
  return ok;
}

(async () => {
  const pruebas = CASOS.flatMap((caso) => ['sinToken', 'tokenMalo'].map((tipo) => [caso, tipo]));
  let bien = 0;
  for (let i = 0; i < pruebas.length; i += 10) {
    const resultados = await Promise.all(pruebas.slice(i, i + 10).map(([caso, tipo]) => probar(caso, tipo)));
    bien += resultados.filter(Boolean).length;
  }
  console.log(`Contrato: ${bien}/${pruebas.length} OK (${BASE})`);
  process.exit(bien === pruebas.length ? 0 : 1);
})();
