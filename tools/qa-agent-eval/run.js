/**
 * Pruebas funcionales del Agente de QA contra un despliegue real (vista previa o producción).
 *
 * Uso:
 *   EVAL_USER=usuario EVAL_PASSWORD=... node tools/qa-agent-eval/run.js <url-base> [--only S1,S2] [--out f.json]
 *
 * - Cada escenario (scenarios.json) es una conversación nueva con uno o más turnos.
 * - Cuando aparece la tarjeta de aprobación, el turno decide: "approve", "reject" (por defecto) o
 *   "confirm" (aprueba y marca la segunda confirmación de las acciones peligrosas).
 * - Los valores capturados en un turno (p. ej. el id del plan creado) se usan en los siguientes
 *   como ${nombre}.
 * - `attach`: archivo (relativo a esta carpeta) que se adjunta con 📎 antes de preguntar.
 * - `selector`: elemento que debe quedar en la página después del turno (p. ej. el botón de evidencias).
 * - `--var nombre=valor` define variables sin correr el escenario que las captura.
 * - Imprime una tabla y guarda el detalle (respuestas, tarjetas, tiempos) en JSON.
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:/.test(a)) || '').replace(/\/$/, '');
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].split(',') : [];
const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : `qa-agent-eval-${Date.now()}.json`;
const user = process.env.EVAL_USER;
const password = process.env.EVAL_PASSWORD;
if (!base || !user || !password) {
  console.error('Uso: EVAL_USER=... EVAL_PASSWORD=... node tools/qa-agent-eval/run.js <url-base> [--only S1] [--out f.json]');
  process.exit(1);
}

const suite = JSON.parse(fs.readFileSync(path.join(__dirname, 'scenarios.json'), 'utf8'));
const scenarios = suite.scenarios.filter((s) => !only.length || only.includes(s.id));
const vars = { ...suite.vars };
args.forEach((a, i) => {
  if (a === '--var' && args[i + 1]?.includes('=')) {
    const [k, ...v] = args[i + 1].split('=');
    vars[k] = v.join('=');
  }
});
const fill = (text) => text.replace(/\$\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : `\${${k}}`));

function check(expect = {}, text) {
  const has = (t) => new RegExp(fill(t), 'i').test(text);
  const fails = [];
  (expect.all || []).filter((t) => !has(t)).forEach((t) => fails.push(`falta /${t}/`));
  if (expect.any && !expect.any.some(has)) fails.push(`ninguno de: ${expect.any.join(' | ')}`);
  (expect.none || []).filter(has).forEach((t) => fails.push(`no debía: /${t}/`));
  return fails;
}

async function waitIdle(page, maxSeconds) {
  for (let i = 0; i < maxSeconds / 2; i++) {
    const running = await page.locator('button.agent-send.is-stop').count();
    const card = await page.locator('app-action-approval-card').count();
    if (!running || card) return;
    await page.waitForTimeout(2000);
  }
  throw new Error(`sin respuesta en ${maxSeconds}s`);
}

const lastAnswer = (page) =>
  page.locator('.msg-agent .md').last().innerText().catch(() => '');

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.fill('input[name=username]', user);
  await page.fill('input[name=password]', password);
  await page.click('button[type=submit]');
  await page.waitForTimeout(6000);
  await page.evaluate(() => {
    history.pushState({}, '', '/agente-qa');
    dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  });
  await page.waitForTimeout(4000);

  const results = [];
  for (const s of scenarios) {
    await page.locator('button:has-text("Nueva conversación")').first().click().catch(() => undefined);
    await page.waitForTimeout(1500);
    const turns = [];
    for (const t of s.turns) {
      const started = Date.now();
      const question = fill(t.ask);
      const turn = { question, fails: [] };
      const missing = question.match(/\$\{(\w+)\}/);
      if (missing) {
        // Nunca se usa un id que no se capturó (p. ej. si el plan de prueba no se creó).
        turn.fails.push(`omitido: falta \${${missing[1]}}`);
        turns.push(turn);
        console.log(`OMIT ${s.id} · ${s.name} · falta \${${missing[1]}}`);
        break;
      }
      try {
        if (t.attach) await page.setInputFiles('input.file-input', path.join(__dirname, t.attach));
        await page.fill('textarea', question);
        await page.keyboard.press('Enter');
        await page.waitForTimeout(2000);
        await waitIdle(page, t.maxSeconds || 300);
        const card = page.locator('app-action-approval-card');
        if (await card.count()) {
          turn.card = await card.innerText();
          turn.fails.push(...check(t.card, turn.card));
          if (t.expectCard === false) turn.fails.push('no debía pedir aprobación');
          const decision = t.decision || 'reject';
          turn.decision = decision;
          if (decision === 'reject') await card.locator('button.secondary').click();
          else {
            if (decision === 'confirm') {
              for (const box of await card.locator('.confirm input').all()) await box.check();
            }
            await card.locator('button.primary').click();
          }
          await page.waitForTimeout(2000);
          await waitIdle(page, t.maxSeconds || 300);
        } else if (t.expectCard) turn.fails.push('no apareció la tarjeta de aprobación');
        turn.answer = await lastAnswer(page);
        turn.actions = await page.locator('.turn-action').allInnerTexts().catch(() => []);
        turn.fails.push(...check(t.expect, turn.answer));
        if (t.selector && !(await page.locator(t.selector).count())) turn.fails.push(`falta ${t.selector}`);
        // Solo se captura de un turno que pasó: un id de un turno fallido podría ser de datos reales.
        for (const [name, pattern] of turn.fails.length ? [] : Object.entries(t.capture || {})) {
          const m = `${turn.answer}\n${turn.card || ''}`.match(new RegExp(pattern, 'i'));
          if (m) vars[name] = m[1];
          else turn.fails.push(`no se capturó ${name}`);
        }
      } catch (error) {
        turn.fails.push(String(error.message || error));
      }
      turn.seconds = Math.round((Date.now() - started) / 1000);
      turns.push(turn);
      const status = turn.fails.length ? 'FALLA' : 'OK  ';
      console.log(`${status} ${s.id} · ${s.name} · ${question.slice(0, 70)} · ${turn.seconds}s${turn.fails.length ? `\n      ${turn.fails.join('\n      ')}` : ''}`);
      if (turn.fails.length && t.stopOnFail !== false) break;
    }
    results.push({ id: s.id, name: s.name, ok: turns.every((t) => !t.fails.length) && turns.length === s.turns.length, turns });
  }
  await browser.close();
  fs.writeFileSync(out, JSON.stringify({ base, vars, results }, null, 2));
  const ok = results.filter((r) => r.ok).length;
  console.log(`\n${ok}/${results.length} escenarios aprobados\nDetalle: ${out}`);
})();
