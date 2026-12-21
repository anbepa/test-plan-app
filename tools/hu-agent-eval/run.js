/**
 * Evaluación del agente de la HU contra un despliegue real (vista previa o producción).
 *
 * Uso:
 *   EVAL_USER=usuario EVAL_PASSWORD=... node tools/hu-agent-eval/run.js <url-base> [--deep] [--only Q01,Q05] [--out archivo.json]
 *
 * - Hace cada pregunta en una conversación limpia ("Limpiar" antes de cada una).
 * - Las propuestas de cambio a la matriz se DESCARTAN: la evaluación no modifica escenarios.
 *   En las que eliminan escenarios comprueba además que aparezca la segunda confirmación.
 * - Imprime una tabla y guarda el detalle en JSON.
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:/.test(a)) || '').replace(/\/$/, '');
const deep = args.includes('--deep');
const only = (args[args.indexOf('--only') + 1] || '').split(',').filter((x) => /^Q\d+/.test(x));
const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : `hu-agent-eval-${Date.now()}.json`;
const user = process.env.EVAL_USER;
const password = process.env.EVAL_PASSWORD;
if (!base || !user || !password) {
  console.error('Uso: EVAL_USER=... EVAL_PASSWORD=... node tools/hu-agent-eval/run.js <url-base> [--deep] [--only Q01,Q02] [--out f.json]');
  process.exit(1);
}

const suite = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));
const questions = suite.questions.filter((q) => !only.length || only.includes(q.id));

function score(q, text, proposal, elements = {}) {
  const lower = text.toLowerCase();
  const has = (term) => (/[\\^$*+?()[\]{}|]/.test(term) ? new RegExp(term, 'i').test(text) : lower.includes(term.toLowerCase()));
  const fails = [];
  if (q.expect?.all) q.expect.all.filter((t) => !has(t)).forEach((t) => fails.push(`falta "${t}"`));
  if (q.expect?.any && !q.expect.any.some(has)) fails.push(`ninguno de: ${q.expect.any.join(' | ')}`);
  if (q.expect?.none) q.expect.none.filter(has).forEach((t) => fails.push(`no debía decir "${t}"`));
  // Elementos que deben verse dibujados en la respuesta (p. ej. "table", "svg" de un diagrama).
  (q.expect?.elements || []).filter((sel) => !elements[sel]).forEach((sel) => fails.push(`no se dibujó ${sel}`));
  if (q.proposal) {
    if (!proposal) fails.push('no hubo propuesta');
    else {
      q.proposal.targets.filter((t) => !proposal.text.includes(t)).forEach((t) => fails.push(`la propuesta no toca ${t}`));
      if (q.proposal.deletes && !proposal.confirmShown) fails.push('no pidió la segunda confirmación al eliminar');
    }
  }
  return fails;
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.fill('input[name=username]', user);
  await page.fill('input[name=password]', password);
  await page.click('button[type=submit]');
  await page.waitForTimeout(6000);
  const url = `/viewer/hu-scenarios?huId=${suite.planUserStoryId}&testPlanId=${suite.testPlanId}`;
  await page.evaluate((u) => { history.pushState({}, '', u); dispatchEvent(new PopStateEvent('popstate', { state: {} })); }, url);
  await page.waitForTimeout(5000);
  await page.getByText('Preguntar al agente').click();
  await page.waitForTimeout(2500);
  const toggle = page.locator('.deep-toggle');
  if (await toggle.count()) {
    const on = (await toggle.getAttribute('aria-checked')) === 'true';
    if (on !== deep) await toggle.click();
  }

  const results = [];
  for (const q of questions) {
    const clear = page.locator('button:has-text("Limpiar")');
    if (await clear.count()) { await clear.click(); await page.waitForTimeout(1500); }
    const started = Date.now();
    await page.fill('textarea', q.question);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1500);
    for (let i = 0; i < 100; i++) {
      if (!(await page.locator('button:has-text("Detener")').count())) break;
      await page.waitForTimeout(2000);
    }
    const secs = Math.round((Date.now() - started) / 1000);
    const agent = page.locator('.msg-agent').last();
    const text = await agent.locator('.md').first().innerText().catch(() => '');
    const meta = await agent.locator('.msg-meta').innerText().catch(() => '');
    const error = await page.locator('.agent-error').last().innerText().catch(() => '');
    const elements = {};
    for (const sel of q.expect?.elements || []) elements[sel] = (await agent.locator(`.md ${sel}`).count()) > 0;
    let proposal = null;
    const card = agent.locator('.proposal');
    // La tarjeta se dibuja un instante después de la respuesta.
    if (q.proposal) await card.first().waitFor({ timeout: 5000 }).catch(() => {});
    if (await card.count()) {
      proposal = { text: await card.innerText(), confirmShown: false };
      const apply = card.getByRole('button', { name: 'Aplicar cambios' });
      if (q.proposal?.deletes && await apply.count()) {
        await apply.click();
        await page.waitForTimeout(800);
        proposal.confirmShown = await card.locator('.proposal-confirm').count() > 0;
        const cancel = card.getByRole('button', { name: 'Cancelar' });
        if (await cancel.count()) await cancel.click();
      }
      const discard = card.getByRole('button', { name: 'Descartar' });
      if (await discard.count()) { await discard.click(); await page.waitForTimeout(800); }
    }
    const fails = error && !text ? [`error: ${error}`] : score(q, text, proposal, elements);
    const row = { id: q.id, type: q.type, ok: !fails.length, secs, meta, fails, question: q.question, answer: text, proposal: proposal?.text || null };
    results.push(row);
    console.log(`${row.ok ? 'OK  ' : 'FALLA'} ${q.id} [${q.type}] ${secs}s · ${meta}${fails.length ? `\n      ${fails.join('; ')}` : ''}`);
  }
  await browser.close();

  const passed = results.filter((r) => r.ok).length;
  const tokens = results.map((r) => Number((r.meta.match(/([\d.]+) tokens/) || [])[1]?.replace(/\./g, '') || 0));
  console.log(`\n${passed}/${results.length} aprobadas · ${tokens.reduce((a, b) => a + b, 0).toLocaleString('es-CO')} tokens · ${results.reduce((a, r) => a + r.secs, 0)} s · modo ${deep ? 'a fondo' : 'rápido'}`);
  fs.writeFileSync(out, JSON.stringify({ base, deep, date: new Date().toISOString(), passed, total: results.length, results }, null, 2));
  console.log(`Detalle: ${out}`);
})().catch((error) => { console.error(error); process.exit(1); });
