import { DetailedTestCase } from '@domain/models/hu-data.model';

/**
 * Edición de la matriz de escenarios por el agente de la HU (CRUD completo).
 * Todas las referencias de una misma llamada usan la numeración que ve el QA ANTES
 * de la llamada (CP3 = tercer escenario, paso 2 = segundo paso), aunque otras
 * operaciones de la misma llamada borren o inserten. La llamada es atómica:
 * si una operación es inválida no se aplica ninguna.
 */

export type ScenarioField = 'title' | 'preconditions' | 'expected_results' | 'step';

export interface ScenarioOp {
  op: 'add_case' | 'update_case' | 'delete_case' | 'add_step' | 'update_step' | 'delete_step' | 'append_text';
  case?: number;
  step?: number;
  /** add_step: insertar después de este paso (0 = al inicio). Por defecto, al final. */
  after_step?: number;
  /** add_case: posición del nuevo escenario (1 = primero). Por defecto, al final. */
  position?: number;
  title?: string;
  preconditions?: string;
  expected_results?: string;
  steps?: string[];
  text?: string;
  /** append_text: campo al que se agrega la anotación. */
  field?: ScenarioField;
}

export interface ScenarioChange {
  kind: 'add' | 'update' | 'delete';
  target: string;
  detail: string;
  before?: string;
  after?: string;
}

export interface ScenarioEditResult {
  cases: DetailedTestCase[];
  changes: ScenarioChange[];
  errors: string[];
}

interface WorkStep {
  text: string;
  dbId?: string;
  deleted: boolean;
  inserts: { after: number; text: string }[];
}
interface WorkCase {
  tc: DetailedTestCase;
  steps: WorkStep[];
  headInserts: string[];
  tailInserts: string[];
  deleted: boolean;
}

/** Campos de texto del escenario que el agente puede editar. */
type CaseTextField = 'title' | 'preconditions' | 'expectedResults';

const MAX_TEXT = 4000;

export function applyScenarioOps(cases: DetailedTestCase[], ops: ScenarioOp[]): ScenarioEditResult {
  const errors: string[] = [];
  const changes: ScenarioChange[] = [];
  const work: WorkCase[] = cases.map((tc) => ({
    tc: { ...tc, steps: [] },
    steps: (tc.steps || []).map((s) => ({ text: s.accion || '', dbId: s.dbId, deleted: false, inserts: [] })),
    headInserts: [],
    tailInserts: [],
    deleted: false,
  }));
  const newCases: { position: number; tc: DetailedTestCase }[] = [];

  if (!Array.isArray(ops) || !ops.length) return { cases, changes, errors: ['No llegaron operaciones.'] };

  ops.forEach((raw, i) => {
    const op = (raw || {}) as ScenarioOp;
    const where = `Operación ${i + 1} (${op.op || 'sin op'})`;
    const getCase = (): WorkCase | null => {
      const n = Number(op.case);
      if (!Number.isInteger(n) || n < 1 || n > work.length) {
        errors.push(`${where}: el escenario CP${op.case ?? '?'} no existe (hay ${work.length}).`);
        return null;
      }
      if (work[n - 1].deleted) {
        errors.push(`${where}: CP${n} ya se elimina en esta misma llamada.`);
        return null;
      }
      return work[n - 1];
    };
    const getStep = (wc: WorkCase): WorkStep | null => {
      const n = Number(op.step);
      if (!Number.isInteger(n) || n < 1 || n > wc.steps.length) {
        errors.push(`${where}: el paso ${op.step ?? '?'} no existe en CP${op.case} (tiene ${wc.steps.length}).`);
        return null;
      }
      if (wc.steps[n - 1].deleted) {
        errors.push(`${where}: el paso ${n} de CP${op.case} ya se elimina en esta llamada.`);
        return null;
      }
      return wc.steps[n - 1];
    };
    const text = (value: unknown) =>
      String(value ?? '')
        .trim()
        .slice(0, MAX_TEXT);

    switch (op.op) {
      case 'add_case': {
        const title = text(op.title);
        const steps = (Array.isArray(op.steps) ? op.steps : []).map(text).filter(Boolean);
        if (!title) {
          errors.push(`${where}: falta el título.`);
          return;
        }
        if (!steps.length) {
          errors.push(`${where}: el escenario nuevo necesita al menos un paso.`);
          return;
        }
        const position = Number.isInteger(Number(op.position))
          ? Math.min(Math.max(Number(op.position), 1), work.length + 1)
          : work.length + 1;
        newCases.push({
          position,
          tc: {
            title,
            preconditions: text(op.preconditions),
            expectedResults: text(op.expected_results),
            steps: steps.map((accion, idx) => ({ numero_paso: idx + 1, accion })),
          },
        });
        changes.push({
          kind: 'add',
          target: 'Nuevo escenario',
          detail: title,
          after: [
            `Precondiciones: ${text(op.preconditions) || '—'}`,
            ...steps.map((s, idx) => `${idx + 1}. ${s}`),
            `Resultado esperado: ${text(op.expected_results) || '—'}`,
          ].join('\n'),
        });
        return;
      }
      case 'update_case': {
        const wc = getCase();
        if (!wc) return;
        const fields: [CaseTextField, string, unknown][] = [
          // Algunos modelos mandan `field` + `text`, como en append_text.
          ['title', 'título', op.title ?? (op.field === 'title' ? op.text : undefined)],
          ['preconditions', 'precondiciones', op.preconditions ?? (op.field === 'preconditions' ? op.text : undefined)],
          [
            'expectedResults',
            'resultado esperado',
            op.expected_results ?? (op.field === 'expected_results' ? op.text : undefined),
          ],
        ];
        const touched = fields.filter(([, , value]) => value !== undefined && value !== null && text(value) !== '');
        if (!touched.length) {
          errors.push(`${where}: indica title, preconditions o expected_results.`);
          return;
        }
        for (const [key, label, value] of touched) {
          const before = String(wc.tc[key] || '');
          wc.tc[key] = text(value);
          changes.push({
            kind: 'update',
            target: `CP${op.case}`,
            detail: `Cambia ${label}`,
            before,
            after: text(value),
          });
        }
        return;
      }
      case 'delete_case': {
        const wc = getCase();
        if (!wc) return;
        wc.deleted = true;
        changes.push({ kind: 'delete', target: `CP${op.case}`, detail: `Elimina el escenario «${wc.tc.title}»` });
        return;
      }
      case 'add_step': {
        const wc = getCase();
        if (!wc) return;
        const value = text(op.text);
        if (!value) {
          errors.push(`${where}: falta el texto del paso.`);
          return;
        }
        if (op.after_step === undefined || op.after_step === null) {
          wc.tailInserts.push(value);
          changes.push({ kind: 'add', target: `CP${op.case}`, detail: 'Agrega un paso al final', after: value });
          return;
        }
        const after = Number(op.after_step);
        if (!Number.isInteger(after) || after < 0 || after > wc.steps.length) {
          errors.push(
            `${where}: after_step ${op.after_step} no existe en CP${op.case} (tiene ${wc.steps.length} pasos).`,
          );
          return;
        }
        if (after === 0) wc.headInserts.push(value);
        else wc.steps[after - 1].inserts.push({ after, text: value });
        changes.push({
          kind: 'add',
          target: `CP${op.case}`,
          detail: after === 0 ? 'Agrega un paso al inicio' : `Agrega un paso después del paso ${after}`,
          after: value,
        });
        return;
      }
      case 'update_step': {
        const wc = getCase();
        if (!wc) return;
        const st = getStep(wc);
        if (!st) return;
        const value = text(op.text);
        if (!value) {
          errors.push(`${where}: falta el texto nuevo del paso.`);
          return;
        }
        changes.push({
          kind: 'update',
          target: `CP${op.case} · paso ${op.step}`,
          detail: 'Cambia el paso',
          before: st.text,
          after: value,
        });
        st.text = value;
        return;
      }
      case 'delete_step': {
        const wc = getCase();
        if (!wc) return;
        const st = getStep(wc);
        if (!st) return;
        st.deleted = true;
        changes.push({
          kind: 'delete',
          target: `CP${op.case} · paso ${op.step}`,
          detail: 'Elimina el paso',
          before: st.text,
        });
        return;
      }
      case 'append_text': {
        const wc = getCase();
        if (!wc) return;
        const value = text(op.text);
        if (!value) {
          errors.push(`${where}: falta el texto de la anotación.`);
          return;
        }
        if (op.field === 'step') {
          const st = getStep(wc);
          if (!st) return;
          const before = st.text;
          st.text = joinNote(before, value);
          changes.push({
            kind: 'update',
            target: `CP${op.case} · paso ${op.step}`,
            detail: 'Agrega una anotación',
            before,
            after: st.text,
          });
          return;
        }
        const key =
          op.field === 'title'
            ? 'title'
            : op.field === 'preconditions'
              ? 'preconditions'
              : op.field === 'expected_results'
                ? 'expectedResults'
                : null;
        if (!key) {
          errors.push(`${where}: field debe ser title, preconditions, expected_results o step.`);
          return;
        }
        const before = String(wc.tc[key] || '');
        wc.tc[key] = joinNote(before, value);
        const label =
          key === 'expectedResults' ? 'resultado esperado' : key === 'preconditions' ? 'precondiciones' : 'título';
        changes.push({
          kind: 'update',
          target: `CP${op.case}`,
          detail: `Agrega una anotación a ${label}`,
          before,
          after: wc.tc[key],
        });
        return;
      }
      default:
        errors.push(
          `${where}: operación desconocida. Usa add_case, update_case, delete_case, add_step, update_step, delete_step o append_text.`,
        );
    }
  });

  if (errors.length) return { cases, changes: [], errors };

  const rebuilt: DetailedTestCase[] = [];
  const pushNew = (position: number) =>
    newCases.filter((n) => n.position === position).forEach((n) => rebuilt.push(n.tc));
  work.forEach((wc, index) => {
    pushNew(index + 1);
    if (wc.deleted) return;
    const steps: { accion: string; dbId?: string }[] = wc.headInserts.map((accion) => ({ accion }));
    wc.steps.forEach((st) => {
      if (!st.deleted) steps.push({ accion: st.text, ...(st.dbId ? { dbId: st.dbId } : {}) });
      st.inserts.forEach((ins) => steps.push({ accion: ins.text }));
    });
    wc.tailInserts.forEach((accion) => steps.push({ accion }));
    rebuilt.push({ ...wc.tc, steps: steps.map((s, idx) => ({ ...s, numero_paso: idx + 1 })) });
  });
  pushNew(work.length + 1);

  if (!rebuilt.length) return { cases, changes: [], errors: ['La matriz no puede quedar sin escenarios.'] };
  const empty = rebuilt.findIndex((tc) => !tc.steps.length);
  if (empty >= 0) return { cases, changes: [], errors: [`El escenario «${rebuilt[empty].title}» quedaría sin pasos.`] };

  return { cases: rebuilt, changes, errors: [] };
}

/** Matriz completa (o los escenarios pedidos) en texto numerado, para que el agente la lea. */
export function describeScenarios(cases: DetailedTestCase[], only?: number[], maxChars = 14_000): string {
  if (!cases.length) return 'La matriz no tiene escenarios.';
  const wanted = Array.isArray(only) && only.length ? new Set(only.map(Number)) : null;
  const blocks = cases
    .map((tc, index) => {
      const n = index + 1;
      if (wanted && !wanted.has(n)) return '';
      return [
        `CP${n} · ${tc.title || '(sin título)'}`,
        `Precondiciones: ${tc.preconditions || '—'}`,
        'Pasos:',
        ...(tc.steps || []).map((s, idx) => `  ${idx + 1}. ${s.accion}`),
        `Resultado esperado: ${tc.expectedResults || '—'}`,
        ...(tc.coveredCriteria?.length ? [`Criterios: ${tc.coveredCriteria.join(', ')}`] : []),
      ].join('\n');
    })
    .filter(Boolean);
  const text = `La matriz tiene ${cases.length} escenario(s).\n\n${blocks.join('\n\n')}`;
  return text.length > maxChars
    ? `${text.slice(0, maxChars)}\n…[recortado: pide escenarios concretos con cases]`
    : text;
}

/** Firma de la matriz para detectar si cambió entre la propuesta y su aplicación. */
export function scenariosSignature(cases: DetailedTestCase[]): string {
  return JSON.stringify(
    (cases || []).map((tc) => [
      tc.title || '',
      tc.preconditions || '',
      tc.expectedResults || '',
      (tc.steps || []).map((s) => s.accion || ''),
    ]),
  );
}

function joinNote(base: string, note: string): string {
  const trimmed = String(base || '').trimEnd();
  if (!trimmed) return note;
  return /[.:;!?]$/.test(trimmed) ? `${trimmed} ${note}` : `${trimmed}. ${note}`;
}
