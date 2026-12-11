import {
  buildRiskMatrixPayloads,
  riskMatrixMissing,
  workItemHtmlUrl,
  buildPlanDescriptionHtml,
  buildRisksTableHtml,
  risksClipboardText,
  escapeHtml,
  parseJudgeResponse,
  riskClassification,
  toAgentRisk,
  toAgentScenario,
  verifyPublishedPlan,
  weakScenarioTargets,
  applyRewrites,
  buildRewritePrompt,
  parseRewriteList,
  rewriteMaxTokens,
  criterionCoverage,
  overLimitScenarioIds,
  coverageLine,
  toScenarioType,
  outOfScopeScenarios,
  criteriaCacheKey,
  doubtsOfCriteria,
  applyDoubtsToScenarios,
  doubtsBlock,
  isRegressionScenario,
} from './agent-plan';
import { AgentRunContext } from './agent-mode.model';

const risk = toAgentRisk({
  probabilidadDe: 'que el reporte omita el número del recaudo',
  puedeOcurrir: 'un mapeo incompleto del campo',
  loQuePodriaOcasionar: 'conciliaciones erradas',
  impactLevel: 4,
  probabilityLevel: 50,
  positiveScenarios: ['Reporte con DPP'],
  alternateScenarios: ['Reporte sin recaudo'],
});

const context: AgentRunContext = {
  hu: { id: '8106873', title: 'Número del recaudo', sprint: 'Sprint 259', description: 'd', acceptanceCriteria: 'c' },
  scope: 'Alcance <b>con</b> etiquetas',
  scenarios: [
    toAgentScenario({ title: 'Escenario aprobado', steps: [{ numero_paso: 1, accion: 'Ingresar' }], coveredCriteria: ['CA-01'] }, 0),
    { ...toAgentScenario({ title: 'Escenario rechazado' }, 1), decision: 'rejected' },
  ],
  risks: [risk],
  sections: {
    planTitle: 'TEST PLAN EVC00057_ 8106873 SPRINT 259', repositoryLink: 'https://repo', teamContent: 'Analista de Pruebas – Bancolombia: Ana',
    outOfScope: 'Fuera', strategy: 'Estrategia', limitations: 'Limitaciones', assumptions: 'Supuestos',
  },
};

describe('agent-plan', () => {
  it('toAgentScenario normaliza pasos en texto o en objetos', () => {
    const a = toAgentScenario({ title: 'X', steps: '1. Abrir\n2) Guardar' }, 0);
    expect(a.steps.map((s) => s.accion)).toEqual(['Abrir', 'Guardar']);
    const b = toAgentScenario({ title: 'Y', steps: [{ accion: 'Uno' }, { action: 'Dos' }, {}] }, 1);
    expect(b.steps).toEqual([{ numero_paso: 1, accion: 'Uno' }, { numero_paso: 2, accion: 'Dos' }]);
    expect(b.decision).toBe('pending');
  });

  it('parseJudgeResponse acepta texto alrededor del JSON y acota el puntaje', () => {
    expect(parseJudgeResponse('ok {"score": 140, "uncovered": ["CA-02"], "issues": []} fin'))
      .toEqual({ score: 100, uncovered: ['CA-02'], issues: [], duplicates: [], weak: [] });
    expect(() => parseJudgeResponse('sin json')).toThrowError(/JSON/);
  });

  it('el HTML del plan excluye escenarios rechazados, escapa texto y no incluye riesgos', () => {
    const html = buildPlanDescriptionHtml(context);
    expect(html).toContain('Escenario aprobado');
    expect(html).not.toContain('Escenario rechazado');
    expect(html).toContain('Alcance &lt;b&gt;con&lt;/b&gt; etiquetas');
    expect(html).toContain('data-azure-hu="8106873"');
    expect(html).not.toContain('Riesgos para la estrategia de pruebas');
    expect(html).not.toContain('Reporte sin recaudo');
    expect(html).not.toContain('<h1');
  });

  it('clasifica riesgos por impacto y probabilidad', () => {
    expect(riskClassification(risk)).toBe('Medio');
    expect(riskClassification({ ...risk, impactLevel: 5, probabilityLevel: 75 })).toBe('Alto');
    expect(riskClassification({ ...risk, impactLevel: 2, probabilityLevel: 25 })).toBe('Bajo');
    expect(buildRisksTableHtml([])).toContain('No se identificaron riesgos');
    expect(buildRisksTableHtml([risk])).toContain('Escenarios Alternos');
    expect(risksClipboardText([risk])).toContain('Descripción Riesgo: Probabilidad de que el reporte omita');
  });

  it('verifyPublishedPlan detecta diferencias', () => {
    const html = buildPlanDescriptionHtml(context);
    const expected = { title: context.sections!.planTitle, scenarioTitles: ['Escenario aprobado'], fields: { 'Custom.App': 'NU0139001' } };
    expect(verifyPublishedPlan(expected, { 'System.Title': expected.title, 'System.Description': html, 'Custom.App': 'NU0139001' })).toEqual([]);
    const problems = verifyPublishedPlan(expected, { 'System.Title': 'otro', 'System.Description': '<p>x</p>', 'Custom.App': '' });
    expect(problems.length).toBe(3);
  });

  it('escapeHtml', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });

  it('workItemHtmlUrl convierte la URL de API en el enlace de Azure', () => {
    expect(workItemHtmlUrl('https://dev.azure.com/Org/abc-123/_apis/wit/workItems/7695070'))
      .toBe('https://dev.azure.com/Org/abc-123/_workitems/edit/7695070');
    expect(workItemHtmlUrl('javascript:alert(1)')).toBe('');
    expect(workItemHtmlUrl(undefined)).toBe('');
  });

  it('buildRiskMatrixPayloads arma el cuerpo que espera la Matriz de Riesgos', () => {
    let n = 0;
    const config = { enabled: true, appCode: 'NU0139001', repositoryName: '', repositoryTable: 'NU0139001_SAF_ms_income', responsible: 'QA' };
    const [p] = buildRiskMatrixPayloads([risk], '7695070', config, new Date(2026, 11, 10, 10, 0, 0), () => `u${++n}`);
    expect(p.fecha_identificacion_riesgo).toBe('10/12/2026');
    expect(p.id_testplan).toBe('7695070');
    expect(p.codigo_aplicacion).toBe('NU0139001');
    expect(p.repository_name).toBe('NU0139001');
    expect(p.repository_table).toBe('NU0139001_SAF_ms_income');
    expect(p.descripcion).toMatch(/^Probabilidad de /);
    expect(['Alto', 'Medio', 'Bajo']).toContain(p.clasificacion_riesgo);
    expect(p.escenarios_positivos.every((s) => s.type_of_scenario === 'Manual' && s.uid.startsWith('u'))).toBeTrue();
    expect(p.escenarios_positivos_unidos).toBe(p.escenarios_positivos.map((s) => s.description).join(' // '));
    expect(/^\d+$/.test(p.id_riesgo)).toBeTrue();
  });

  it('riskMatrixMissing pide código y responsable', () => {
    expect(riskMatrixMissing({ enabled: true, appCode: '', repositoryName: '', repositoryTable: '', responsible: ' ' }))
      .toEqual(['código de aplicación', 'responsable']);
  });

  it('parseJudgeResponse lee los escenarios débiles sin repetir ni aceptar números inválidos', () => {
    const v = parseJudgeResponse('{"score": 78, "weak": [{"n": 2, "reason": "contradictorio"}, {"n": 2, "reason": "otra"}, {"n": 0}, {"numero": 3, "motivo": "ambiguo"}]}');
    expect(v.weak).toEqual([{ n: 2, reason: 'contradictorio' }, { n: 3, reason: 'ambiguo' }]);
  });

  it('weakScenarioTargets ignora números fuera de la lista y los duplicados que se descartan', () => {
    const list = [0, 1, 2].map((i) => toAgentScenario({ title: `E${i + 1}`, steps: ['a'], coveredCriteria: ['CA-01'] }, i));
    const targets = weakScenarioTargets([{ n: 1, reason: 'r1' }, { n: 2, reason: '' }, { n: 9, reason: 'x' }], list, ['esc-1']);
    expect(targets).toEqual([{ id: 'esc-2', n: 2, reason: 'Reescribir para que sea verificable.' }]);
  });

  it('applyRewrites reemplaza en su lugar solo lo señalado y conserva id, decisión y criterio', () => {
    const list = [
      toAgentScenario({ title: 'Positivo', steps: ['a'], expectedResults: 'ok', coveredCriteria: ['CA-01'] }, 0),
      { ...toAgentScenario({ title: 'Negativo débil', steps: ['b'], expectedResults: 'A o B', coveredCriteria: ['CA-01'] }, 1), decision: 'approved' as const },
    ];
    const raw = 'x {"scenarios": [{"n": 2, "title": "Negativo claro", "steps": ["Cargar", "Ver"], "expectedResults": "Paso 1 → rechaza\\nPaso 2 → mensaje exacto"}, {"n": 7, "title": "intruso", "steps": ["z"], "expectedResults": "z"}]}';
    const { scenarios, fixed } = applyRewrites(raw, [{ id: 'esc-2', n: 2 }], list);
    expect(fixed).toBe(1);
    expect(scenarios.length).toBe(2);
    expect(scenarios[0]).toBe(list[0]);
    expect(scenarios[1].id).toBe('esc-2');
    expect(scenarios[1].decision).toBe('approved');
    expect(scenarios[1].title).toBe('Negativo claro');
    expect(scenarios[1].coveredCriteria).toEqual(['CA-01']);
    expect(scenarios[1].steps.length).toBe(2);
  });

  it('applyRewrites no cambia nada si la respuesta no sirve', () => {
    const list = [toAgentScenario({ title: 'E1', steps: ['a'], expectedResults: 'ok' }, 0)];
    expect(applyRewrites('sin json', [{ id: 'esc-1', n: 1 }], list)).toEqual({ scenarios: list, fixed: 0 });
    expect(applyRewrites('{"scenarios": [{"n": 1, "title": "vacío"}]}', [{ id: 'esc-1', n: 1 }], list).fixed).toBe(0);
  });

  it('buildRewritePrompt pide conservar criterio y tipo sin agregar escenarios', () => {
    const list = [toAgentScenario({ title: 'E1', steps: ['a'], expectedResults: 'ok', coveredCriteria: ['CA-03'] }, 0)];
    const prompt = buildRewritePrompt(context.hu!, 'CA-03 algo', [{ n: 1, reason: 'contradictorio' }], list);
    expect(prompt).toContain('Problema señalado por el revisor: contradictorio');
    expect(prompt).toContain('no agregues ni quites escenarios');
    expect(prompt).toContain('mismo tipo');
  });

  it('parseRewriteList rescata los escenarios completos de una respuesta cortada', () => {
    const cut = '{"scenarios": [{"n": 1, "title": "A {x}", "steps": ["a"], "expectedResults": "dice \\"ok\\""}, {"n": 2, "title": "B", "steps": ["b"], "expectedResults": "y"}, {"n": 3, "title": "C cort';
    expect(parseRewriteList(cut).map((x) => x.n)).toEqual([1, 2]);
    expect(parseRewriteList('{"scenarios": [{"n": 4}]}')).toEqual([{ n: 4 }]);
    expect(parseRewriteList('nada')).toEqual([]);
  });

  it('rewriteMaxTokens crece con la cantidad de escenarios y tiene tope', () => {
    expect(rewriteMaxTokens(1)).toBe(1500);
    expect(rewriteMaxTokens(6)).toBe(6000);
    expect(rewriteMaxTokens(20)).toBe(8000);
  });

  it('toAgentScenario lee el tipo positivo/negativo/ambos', () => {
    expect(toAgentScenario({ title: 'a', tipo: 'Negativo' }, 0).tipo).toBe('negativo');
    expect(toAgentScenario({ title: 'b', tipo: 'positivo y negativo (ambos)' }, 0).tipo).toBe('ambos');
    expect(toAgentScenario({ title: 'c' }, 0).tipo).toBeUndefined();
    expect(toScenarioType('alterno')).toBe('negativo');
  });

  it('criterionCoverage cuenta por criterio, «ambos» en las dos columnas y sin contar rechazados', () => {
    const sc = (i: number, cov: string[], tipo?: string, rejected = false) => ({ ...toAgentScenario({ title: `E${i}`, coveredCriteria: cov, tipo }, i), ...(rejected ? { decision: 'rejected' as const } : {}) });
    const list = [sc(0, ['CA-01'], 'positivo'), sc(1, ['CA-01'], 'negativo'), sc(2, ['CA-02'], 'ambos'), sc(3, ['CA-02'], 'positivo', true), sc(4, ['CA-02'])];
    const cov = criterionCoverage(['CA-01', 'CA-02', 'CA-03'], list);
    expect(cov).toEqual([
      { id: 'CA-01', positivos: 1, negativos: 1, sinTipo: 0 },
      { id: 'CA-02', positivos: 1, negativos: 1, sinTipo: 1 },
      { id: 'CA-03', positivos: 0, negativos: 0, sinTipo: 0 },
    ]);
    expect(coverageLine(cov)).toBe('CA-01 +1/−1 · CA-02 +1/−1 (1 sin tipo) · CA-03 sin escenario');
  });

  it('overLimitScenarioIds descarta el segundo positivo de un criterio solo si no cubre otro criterio', () => {
    const sc = (i: number, cov: string[], tipo: string) => toAgentScenario({ title: `E${i}`, coveredCriteria: cov, tipo }, i);
    const list = [sc(0, ['CA-01'], 'positivo'), sc(1, ['CA-01'], 'positivo'), sc(2, ['CA-01', 'CA-02'], 'positivo'), sc(3, ['CA-01'], 'negativo')];
    expect(overLimitScenarioIds(['CA-01', 'CA-02'], list)).toEqual(['esc-2']);
    expect(overLimitScenarioIds(['CA-01'], [sc(0, ['CA-01'], 'positivo'), sc(1, ['CA-01'], 'negativo')])).toEqual([]);
  });

  it('outOfScopeScenarios: aprobados que no cubren ningún CA de la HU', () => {
    const mk = (id: string, covered: string[], decision: any = 'approved'): any =>
      ({ id, title: id, preconditions: '', steps: [], expectedResults: '', coveredCriteria: covered, decision });
    const list = [mk('a', ['CA-01']), mk('b', ['RT-06']), mk('c', []), mk('d', ['RT-07'], 'rejected'), mk('e', ['ca-02', 'RT-01'])];
    expect(outOfScopeScenarios(['CA-01', 'CA-02'], list).map((s) => s.id)).toEqual(['c']);
    expect(outOfScopeScenarios([], list)).toEqual([]);
  });

  it('criteriaCacheKey: estable con espacios, cambia con el texto o la versión', () => {
    const k = criteriaCacheKey('1. Mostrar  COP\n2. No USD', 'v2');
    expect(criteriaCacheKey('1. Mostrar COP 2. No USD', 'v2')).toBe(k);
    expect(criteriaCacheKey('1. Mostrar COP 2. No EUR', 'v2')).not.toBe(k);
    expect(criteriaCacheKey('1. Mostrar COP 2. No USD', 'v3')).not.toBe(k);
  });

  it('doubtsOfCriteria + applyDoubtsToScenarios + doubtsBlock: la duda llega al escenario y a Supuestos', () => {
    const groups: any = [{ title: '', criteria: [
      { id: 'CA-01', text: 'a', options: [], note: '' },
      { id: 'CA-02', text: 'b', options: [], note: '¿Cuál es el estado final?' },
    ], summaries: [] }];
    const doubts = doubtsOfCriteria(groups);
    expect(doubts).toEqual([{ id: 'CA-02', question: '¿Cuál es el estado final?' }]);
    const mk = (id: string, covered: string[]): any =>
      ({ id, title: 'T' + id, preconditions: 'Usuario con acceso.', steps: [], expectedResults: '', coveredCriteria: covered, decision: 'approved' });
    const out = applyDoubtsToScenarios(doubts, [mk('a', ['CA-01']), mk('b', ['CA-02'])]);
    expect(out[0].preconditions).toBe('Usuario con acceso.');
    expect(out[1].preconditions).toBe('Usuario con acceso. Pendiente de confirmar con el área funcional: cuál es el estado final.');
    expect(out[1].preconditions).not.toContain('?');
    expect(out[1].preconditions).toContain('Usuario con acceso.');
    // idempotente
    const again = applyDoubtsToScenarios(doubts, out);
    expect(again[1].preconditions).toBe(out[1].preconditions);
    expect(doubtsBlock(doubts, out)).toContain('CA-02: ¿Cuál es el estado final? (afecta: Tb)');
    expect(doubtsBlock([], out)).toBe('');
  });

  it('isRegressionScenario y outOfScopeScenarios: la regresión no es «fuera de alcance»', () => {
    const mk = (title: string, covered: string[]): any =>
      ({ id: title, title, preconditions: '', steps: [], expectedResults: '', coveredCriteria: covered, decision: 'approved' });
    expect(isRegressionScenario(mk('Regresión – vista DPP', ['RT-06']))).toBe(true);
    expect(isRegressionScenario(mk('Regresión – algo', []))).toBe(true);
    expect(isRegressionScenario(mk('Filtro ML', ['RT-01', 'RT-02']))).toBe(true);
    expect(isRegressionScenario(mk('Filtro ML', ['CA-01', 'RT-02']))).toBe(false);
    expect(isRegressionScenario(mk('Filtro ML', []))).toBe(false);
    const list = [mk('Regresión – x', ['RT-06']), mk('Sin criterio', ['XX']), mk('Cubre', ['CA-01'])];
    expect(outOfScopeScenarios(['CA-01'], list).map((s) => s.title)).toEqual(['Sin criterio']);
  });
});
