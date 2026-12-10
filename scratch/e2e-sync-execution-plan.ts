/**
 * E2E de «Sincronizar con plan» contra la BD real de Supabase.
 *
 * Usa el mismo código que el botón de /viewer/execute-plan
 * (ExecutionPlanSyncService + DatabaseService) y reproduce lo que hace la
 * pantalla: crea un test run y su ejecución desde la HU, edita / elimina /
 * agrega escenarios como lo hacen los métodos del componente, guarda la
 * ejecución y sincroniza con el plan. Luego verifica la HU en la BD.
 *
 * Uso (desde la raíz del repo):
 *   npx esbuild scratch/e2e-sync-execution-plan.ts --bundle --platform=node \
 *     --outfile=/tmp/e2e-sync.cjs --tsconfig=tsconfig.json
 *   SUPABASE_URL=... SUPABASE_SECRET_KEY=... HU_UUID=... node /tmp/e2e-sync.cjs
 *
 * La clave secreta ignora RLS: este script NO prueba las políticas RLS.
 */
import { createClient } from '@supabase/supabase-js';
import { DatabaseService } from '../src/app/services/database/database.service';
import { DatabaseHelperService } from '../src/app/services/database/database-helper.service';
import { ExecutionPlanSyncService } from '../src/app/services/core/execution-plan-sync.service';
import { PlanExecution, TestCaseExecution } from '../src/app/models/hu-data.model';

const url = process.env['SUPABASE_URL']!;
const key = process.env['SUPABASE_SECRET_KEY']!;
const huUuid = process.env['HU_UUID']!;
if (!url || !key || !huUuid) throw new Error('Faltan SUPABASE_URL, SUPABASE_SECRET_KEY o HU_UUID');

// En la app, user_id de test_cases / test_case_steps lo pone la BD con el
// default auth.uid() del usuario con sesión. Con la clave secreta no hay
// auth.uid(), así que aquí se agrega el dueño de la HU en esos inserts.
let ownerId = '';
const ownerFetch: typeof fetch = (input: any, init?: any) => {
  const target = typeof input === 'string' ? input : (input instanceof URL ? input.href : String(input?.url || ''));
  if (ownerId && init?.method === 'POST' && /\/rest\/v1\/(test_cases|test_case_steps)(\?|$)/.test(target) && typeof init.body === 'string') {
    const body = JSON.parse(init.body);
    const withOwner = (row: any) => ({ user_id: ownerId, ...row });
    init = { ...init, body: JSON.stringify(Array.isArray(body) ? body.map(withOwner) : withOwner(body)) };
    // Los inserts de varias filas llevan ?columns=...: agregar user_id a esa lista
    const u = new URL(target);
    const cols = u.searchParams.get('columns');
    if (cols && !cols.includes('user_id')) {
      u.searchParams.set('columns', `${cols},"user_id"`);
      input = u.toString();
    }
  }
  return fetch(input, init);
};
const supabase = createClient(url, key, { auth: { persistSession: false }, global: { fetch: ownerFetch } });
const clientService: any = { supabase };
const db = new DatabaseService(clientService, new DatabaseHelperService(clientService));
const sync = new ExecutionPlanSyncService(db);

const results: { check: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail?: string) {
  results.push({ check: name, ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function saveExecution(exec: PlanExecution, userId: string) {
  const { error } = await supabase.from('plan_executions').upsert({
    id: exec.id, user_id: userId, hu_id: exec.huId, hu_title: exec.huTitle,
    execution_data: exec, updated_at: new Date().toISOString()
  });
  if (error) throw error;
}

async function loadExecution(id: string): Promise<PlanExecution> {
  const { data, error } = await supabase.from('plan_executions').select('execution_data').eq('id', id).single();
  if (error) throw error;
  return data.execution_data as PlanExecution;
}

async function main() {
  const stamp = Date.now();
  const hu = await db.getUserStoryWithTestCases(huUuid);
  if (!hu) throw new Error('HU no encontrada');
  const before = hu.test_cases;
  console.log(`HU "${hu.title}" (${hu.id}) — ${before.length} casos antes`);
  const userId = hu.user_id;
  ownerId = userId;

  // 1) Crear test run + ejecución, igual que createPlanExecution()
  const execution: PlanExecution = {
    id: `exec_${stamp}_e2esync`,
    huId: hu.custom_id || hu.id,
    huDbUuid: hu.id,
    huTitle: hu.title,
    createdAt: stamp,
    updatedAt: stamp,
    testCases: before.map((tc: any, index: number) => ({
      testCaseId: `tc_${index}`,
      dbId: tc.id,
      title: tc.title,
      preconditions: tc.preconditions,
      expectedResults: tc.expected_results,
      status: 'pending',
      steps: (tc.test_case_steps || []).map((st: any, i: number) => ({
        stepId: `${tc.title.replace(/\s+/g, '_')}_step_${i}`,
        dbId: st.id, numero_paso: st.step_number, accion: st.action,
        status: 'pending', notes: '', evidences: []
      }))
    }))
  };
  await saveExecution(execution, userId);
  const testRunId = `tr-e2e-${stamp.toString(36)}`;
  const { error: trError } = await supabase.from('test_runs').insert({
    id: testRunId, user_id: userId, hu_id: hu.id, hu_title: hu.title,
    test_plan_id: hu.test_plan_id, test_plan_title: 'TEST PLAN EVC00057_ 0 SPRINT 0', name: 'E2E sincronizar con plan',
    status: 'In Progress', notes: 'Creado por la prueba E2E de sincronización', tags: [], milestone: '',
    include_all_test_cases: true, selected_test_case_ids: [], total_test_cases: before.length,
    completed_test_cases: 0, execution_id: execution.id
  });
  if (trError) throw trError;
  console.log(`Test run ${testRunId} / ejecución ${execution.id} creados`);

  // 2) Cambios durante la ejecución
  const edited = execution.testCases[0];
  const editedNewTitle = `${edited.title} (editado en ejecución)`;
  edited.title = editedNewTitle;                                              // finishEditingTitle
  edited.steps[1].accion = `${edited.steps[1].accion} y validar el total`;   // finishEditingStepAction
  edited.steps.push({ stepId: `step_${stamp}`, numero_paso: edited.steps.length + 1, accion: 'Registrar el resultado en la evidencia', status: 'pending', notes: '', evidences: [] }); // addStep
  edited.preconditions = `${edited.preconditions} Dato de prueba: obligación 123456.`;   // saveScenarioDetails

  const removed = execution.testCases[1];                                     // confirmDeleteTestCase
  execution.deletedTestCaseDbIds = [removed.dbId!];
  execution.deletedTestCaseTitles = [removed.title.trim().toLowerCase()];
  execution.testCases.splice(1, 1);

  const added: TestCaseExecution = {                                           // addTestCase + edición
    testCaseId: `tc_${stamp}`,
    title: 'Validar descuento negativo en el reporte de Desembolsos ME',
    preconditions: 'Existe una obligación con discount_value negativo (-150.25).',
    expectedResults: 'El reporte muestra -150.25 en la columna Valor del Descuento.',
    status: 'pending',
    steps: [
      { stepId: `s1_${stamp}`, numero_paso: 1, accion: 'Consultar una obligación con discount_value negativo.', status: 'completed', notes: '', evidences: [] },
      { stepId: `s2_${stamp}`, numero_paso: 2, accion: 'Generar y descargar el reporte de Desembolsos ME.', status: 'completed', notes: '', evidences: [] },
      { stepId: `s3_${stamp}`, numero_paso: 3, accion: 'Verificar el valor en la columna Valor del Descuento.', status: 'failed', notes: '', evidences: [] }
    ]
  };
  execution.testCases.push(added);
  await saveExecution(execution, userId);

  // 3) Vista previa y sincronización (como el botón)
  const reloaded = await loadExecution(execution.id);
  const huUuidResolved = sync.resolveHuDbUuid(reloaded, null);
  check('Resuelve el UUID de la HU desde la ejecución', huUuidResolved === hu.id);
  const preview = await sync.preview(reloaded, huUuidResolved!);
  const kinds = preview.changes.map(c => c.kind).sort().join(',');
  check('Vista previa: 1 editado, 1 nuevo, 1 eliminado', kinds === 'create,delete,update', kinds);
  check('Vista previa: 1 caso sin cambios', preview.unchangedCount === 1, String(preview.unchangedCount));
  const upd = preview.changes.find(c => c.kind === 'update');
  check('Editado detecta título, precondiciones y pasos',
    !!upd && ['title', 'preconditions', 'steps'].every(f => upd.fields.some(x => x.field === f)),
    upd?.fields.map(f => f.field).join(','));

  const result = await sync.apply(reloaded, huUuidResolved!, preview.changes.filter(c => c.selected), null);
  await saveExecution(reloaded, userId);
  check('Sincronización sin fallos', result.failures.length === 0, `aplicados=${result.applied} fallos=${result.failures.join('|')}`);

  // 4) Verificar la HU en la BD
  const after = (await db.getUserStoryWithTestCases(huUuid)).test_cases;
  const titles = after.map((t: any) => t.title);
  console.log('Casos después:', titles);
  check('La HU queda con 3 casos', after.length === 3, String(after.length));
  check('El caso eliminado ya no está en el plan', !after.some((t: any) => t.id === removed.dbId));
  const updRow = after.find((t: any) => t.id === edited.dbId);
  check('El caso editado conserva su id y tiene el título nuevo', updRow?.title === editedNewTitle);
  check('El caso editado tiene 4 pasos con el paso 2 cambiado',
    updRow?.test_case_steps.length === 4 && /validar el total$/.test(updRow.test_case_steps[1].action));
  check('El caso editado tiene las precondiciones nuevas', /obligación 123456/.test(updRow?.preconditions || ''));
  const newRow = after.find((t: any) => t.title === added.title);
  check('El escenario nuevo está en el plan con 3 pasos y sus datos',
    !!newRow && newRow.test_case_steps.length === 3 && newRow.expected_results === added.expectedResults && newRow.preconditions === added.preconditions);
  check('El escenario nuevo quedó al final de la HU',
    !!newRow && after.every((t: any) => t.id === newRow.id || (t.position ?? 0) < newRow.position));
  const saved = await loadExecution(execution.id);
  check('La ejecución guarda el dbId del escenario nuevo', saved.testCases.find(t => t.testCaseId === added.testCaseId)?.dbId === newRow?.id);
  check('Se limpiaron las marcas de eliminados', (saved.deletedTestCaseDbIds || []).length === 0);

  // 5) Segunda sincronización: no debe quedar nada pendiente
  const again = await sync.preview(saved, hu.id);
  check('Segunda vista previa sin cambios', again.changes.length === 0, `${again.changes.length} cambios, ${again.unchangedCount} sin cambios`);

  console.log(JSON.stringify({ testRunId, executionId: execution.id, ok: results.every(r => r.ok) }));
  if (!results.every(r => r.ok)) process.exitCode = 1;
}

main().catch(err => { console.error(err); process.exit(1); });
