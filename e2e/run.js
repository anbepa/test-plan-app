// Pruebas E2E de las fases 0 a 3 (puertos de datos, login, camino único a la API).
// Uso:  node e2e/run.js [baseUrl]      (por defecto http://localhost:4300)
// Requiere EVAL_USER y EVAL_PASSWORD (usuario EXCLUSIVO de pruebas).
// Escribe solo datos propios del usuario de pruebas y los borra al final.
// Sale con código 1 si alguna verificación falla.
const { chromium } = require('playwright');

const BASE = (process.argv[2] || `http://localhost:${process.env.E2E_PORT || 4300}`).replace(/\/$/, '');
const USER = process.env.EVAL_USER;
const PASS = process.env.EVAL_PASSWORD;
const MARK = `[E2E] ${new Date().toISOString().slice(0, 16)}`;

const results = [];
const check = (fase, name, ok, detail = '') => {
  results.push({ fase, name, ok: !!ok, detail });
  console.log(`${ok ? 'OK  ' : 'FALLA'} [${fase}] ${name}${detail ? ' — ' + detail : ''}`);
};

async function login(page) {
  await page.goto(`${BASE}/auth`);
  await page.locator('input[type=text],input[type=email]').first().fill(USER);
  await page.locator('input[type=password]').first().fill(PASS);
  await page.locator('button[type=submit]').first().click();
  await page.waitForURL((u) => !u.pathname.startsWith('/auth'), { timeout: 20000 }).catch(() => {});
}

(async () => {
  if (!USER || !PASS) {
    console.error('Faltan EVAL_USER y EVAL_PASSWORD.');
    process.exit(2);
  }
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  const apiCalls = [];
  const restCalls = [];
  page.on('pageerror', (e) => pageErrors.push(e.message.slice(0, 200)));
  page.on('response', async (r) => {
    const u = new URL(r.url());
    if (u.origin === new URL(BASE).origin && u.pathname.startsWith('/api/')) {
      const auth = !!(await r.request().headerValue('authorization'));
      apiCalls.push({ method: r.request().method(), path: u.pathname, status: r.status(), auth });
    }
    if (/\.supabase\.co\/(rest|storage)\/v1\//.test(r.url())) {
      restCalls.push({ method: r.request().method(), path: u.pathname, status: r.status() });
    }
  });

  try {
    // ---------- Fase 2: login, sesión y guards ----------
    await page.goto(`${BASE}/viewer`);
    await page.waitForTimeout(2500);
    check('F2', 'Sin sesión, una ruta protegida manda a /auth', page.url().includes('/auth'), page.url().replace(BASE, ''));

    await login(page);
    check('F2', 'Login con el usuario de pruebas', !page.url().includes('/auth'), page.url().replace(BASE, ''));

    await page.reload();
    await page.waitForTimeout(3000);
    check('F2', 'La sesión se mantiene al recargar', !page.url().includes('/auth'));

    await page.goto(`${BASE}/auth`);
    await page.waitForTimeout(2500);
    check('F2', 'Con sesión, /auth no se muestra (guest guard)', !page.url().endsWith('/auth'), page.url().replace(BASE, ''));

    // ---------- Fase 1: lecturas por los puertos ----------
    const visit = async (route, label) => {
      const before = restCalls.length;
      const errs = pageErrors.length;
      await page.goto(`${BASE}${route}`);
      await page.waitForTimeout(5000);
      const mine = restCalls.slice(before);
      const bad = mine.filter((c) => c.status >= 400);
      check('F1', `${label} carga sin errores`, pageErrors.length === errs && bad.length === 0,
        `${mine.length} llamadas a Supabase${bad.length ? `, con error: ${bad.map((b) => b.status + ' ' + b.path).join(', ')}` : ''}`);
    };
    await visit('/viewer', 'Ver planes de prueba');
    await visit('/viewer/test-runs', 'Corridas de prueba');
    await visit('/manual-execution', 'Ejecución manual');
    await visit('/configuracion', 'Configuración');
    await visit('/generator', 'Generar planes');

    // Abrir el primer plan, si el usuario de pruebas tiene alguno.
    await page.goto(`${BASE}/viewer`);
    await page.waitForTimeout(4000);
    const card = page.getByRole('button', { name: /test plan|HU/i }).first();
    if (await card.count()) {
      const errs = pageErrors.length;
      await card.click().catch(() => {});
      await page.waitForTimeout(5000);
      const opened = await page.getByText('Ver secciones generales').count();
      check('F1', 'Abrir un plan existente', opened > 0 && pageErrors.length === errs, page.url().replace(BASE, ''));
    } else {
      check('F1', 'Abrir un plan existente', true, 'omitido: el usuario de pruebas no tiene planes');
    }

    // ---------- Fase 3 + Fase 1 (escritura): agente QA ----------
    await page.goto(`${BASE}/agente-qa`);
    await page.waitForTimeout(4000);
    const apiBefore = apiCalls.length;
    await page.locator('.agent-composer textarea').fill(`${MARK} Responde solo con la palabra: listo`);
    await page.locator('.agent-send:not(.is-stop)').click();
    await page.locator('.agent-send.is-stop').waitFor({ timeout: 15000 }).catch(() => {});
    await page.locator('.agent-send:not(.is-stop)').waitFor({ timeout: 120000 });
    await page.waitForTimeout(2000);
    const llm = apiCalls.slice(apiBefore).filter((c) => /proxy|github-models\/chat/.test(c.path));
    check('F3', 'El agente QA llama al proxy de IA', llm.length > 0, llm.map((c) => `${c.method} ${c.path} ${c.status}`).join(', '));
    check('F3', 'Toda llamada al proxy de IA lleva Authorization', llm.length > 0 && llm.every((c) => c.auth));
    check('F3', 'El proxy de IA responde sin error', llm.length > 0 && llm.every((c) => c.status < 400));

    const item = page.locator('.conversations .item', { hasText: MARK }).first();
    check('F1', 'La conversación quedó guardada', (await item.count()) > 0);

    // Borrar la conversación creada por la prueba. Si la IA falló puede estar guardada
    // sin verse en la lista, así que se recarga antes de buscarla.
    if (!(await item.count())) {
      await page.reload();
      await page.waitForTimeout(4000);
    }
    if (await item.count()) {
      await item.hover();
      await item.locator('.delete').click();
      await page.locator('.confirm .danger').click();
      await page.waitForTimeout(3000);
      check('F1', 'La conversación de prueba se borró', (await page.locator('.conversations .item', { hasText: MARK }).count()) === 0);
    }

    // ---------- Global ----------
    const ownApi = apiCalls.filter((c) => !/connections|device|models$/.test(c.path));
    const noAuth = ownApi.filter((c) => !c.auth);
    check('F3', 'Todas las llamadas a /api propias llevan Authorization', noAuth.length === 0,
      noAuth.map((c) => `${c.method} ${c.path}`).join(', '));
    const api5xx = apiCalls.filter((c) => c.status >= 500);
    check('F3', 'Ninguna llamada a /api da error 5xx', api5xx.length === 0, api5xx.map((c) => `${c.status} ${c.path}`).join(', '));
    check('F1', 'Sin errores de JavaScript en la página', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
  } catch (e) {
    check('E2E', 'La prueba terminó sin excepción', false, e.message.split('\n')[0]);
  } finally {
    await browser.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\nResultado: ${results.length - failed.length}/${results.length} OK`);
  process.exit(failed.length ? 1 : 0);
})();
