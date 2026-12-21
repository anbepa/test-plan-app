import {
  buildCriteriaContext,
  CodeAgentRunner,
  codeLayer,
  isFrontScreenFile,
  pickPreloadedDiffs,
  judgeFacts,
  mergeJudgeVotes,
  reconcileChangeLabels,
  recipeLines,
  replaceSection,
  validateEquivalences,
} from './code-agent-runner';

describe('reconcileChangeLabels', () => {
  const changedPaths = ['/domain/usecase/ReportUseCase.java'];
  const diffs = new Map([
    [
      '/domain/usecase/ReportUseCase.java',
      [
        '@@ cerca de la línea 90 @@',
        '  94| LocalDate reportDate = endDate;',
        '+ 95| LocalDate previousMonthEndDate = reportDate.minusDays(1);',
        '- base 118| LocalDateTime dateEnd = dateStart.plusDays(1);',
        '+ 112| var dateEnd = LocalDateTime.now();',
      ].join('\n'),
    ],
  ]);

  it('mantiene (CAMBIO HU) cuando la cita cae en líneas cambiadas', () => {
    const line = '- [RT-01] (CAMBIO HU) Corte al cierre. Fuente: ReportUseCase.java:95';
    expect(reconcileChangeLabels(line, changedPaths, diffs)).toBe(line);
  });

  it('reconoce nombres de archivo abreviados', () => {
    const line = '- [RT-06] (CAMBIO HU) Ventana hasta ahora. Fuente: UseCase.java:112';
    expect(reconcileChangeLabels(line, changedPaths, diffs)).toBe(line);
  });

  it('acepta citas de líneas eliminadas con numeración del archivo base', () => {
    const line = '- [RT-07] (CAMBIO HU) Se eliminó el corte al día siguiente. Fuente: ReportUseCase.java:118';
    expect(reconcileChangeLabels(line, changedPaths, diffs)).toBe(line);
  });

  it('pasa a (EXISTENTE) si las líneas citadas no cambiaron', () => {
    const line = '- [RT-02] (CAMBIO HU) Filtro LIFE. Fuente: ReportUseCase.java:38-39, 142-145';
    expect(reconcileChangeLabels(line, changedPaths, diffs)).toContain('(EXISTENTE)');
  });

  it('pasa a (EXISTENTE) si el archivo citado no está en los cambios de la HU', () => {
    const line = '- [RT-03] (CAMBIO HU) Nombre del archivo. Fuente: api/ReportController.java:133-142';
    expect(reconcileChangeLabels(line, changedPaths, diffs)).toContain('(EXISTENTE)');
  });

  it('no toca líneas sin cita ni comportamientos ya marcados (EXISTENTE)', () => {
    const context = '- [RT-04] (CAMBIO HU) Sin cita\n- [RT-05] (EXISTENTE) Otro. Fuente: ReportUseCase.java:95';
    expect(reconcileChangeLabels(context, changedPaths, diffs)).toBe(context);
  });
});

describe('buildCriteriaContext', () => {
  const agent = [
    '## Resumen técnico',
    'Cambia la fuente del informe.',
    '',
    '## Flujo de ejecución real',
    '- Disparo: GET /report',
    '',
    '## Reglas del código',
    '- [RT-01] (CAMBIO HU) Toma la foto al cierre. Código: `tch.created_at = :date` Fuente: Repo.java:59',
    '- [RT-02] (CAMBIO HU) LIFE creado antes del día 1. Código: `tr.created_at < :startDate` Fuente: Repo.java:117',
    '- [RT-03] (EXISTENTE) Filtro LIFE ≥ 100.000. Código: `value >= 100000` Fuente: UseCase.java:142',
    '',
    '## Búsquedas sin resultado',
    '- "malla": sin cron',
    '',
    '## Datos de prueba sugeridos',
    '- endDate=2024-06-01',
    '',
    '## Archivos revisados',
    '- Repo.java — consultas',
  ].join('\n');
  const judge = [
    '## Cobertura de criterios en el código',
    '- [CA-01] "Malla día 1" → SIN EVIDENCIA. Detalle: no hay cron. Reglas: ninguna',
    '- [CA-02] "Corte al cierre" → IMPLEMENTADO. Detalle: foto al cierre. Reglas: RT-01',
  ].join('\n');

  it('el juez solo recibe flujo, reglas literales y búsquedas', () => {
    const facts = judgeFacts(agent);
    expect(facts).toContain('`tch.created_at = :date`');
    expect(facts).toContain('Búsquedas sin resultado');
    expect(facts).not.toContain('Resumen técnico');
    expect(facts).not.toContain('Datos de prueba');
  });

  it('resuelve las reglas del juez a archivo:línea', () => {
    const context = buildCriteriaContext(agent, judge);
    expect(context).toContain(
      '- [CA-02] "Corte al cierre" → IMPLEMENTADO. Detalle: foto al cierre. Fuente: Repo.java:59',
    );
    expect(context).not.toContain('Reglas: RT-01');
  });

  it('los RT no usados por ningún criterio quedan como no cubiertos, sin código literal', () => {
    const context = buildCriteriaContext(agent, judge);
    const uncovered = context.split('## Comportamientos del código no cubiertos por los criterios')[1];
    expect(uncovered).toContain('- [RT-02] (CAMBIO HU) LIFE creado antes del día 1. Fuente: Repo.java:117');
    expect(uncovered).toContain('[RT-03] (EXISTENTE)');
    expect(uncovered).not.toContain('[RT-01]');
    expect(uncovered).not.toContain('Código:');
  });

  it('sin respuesta válida del juez conserva el contexto del agente', () => {
    expect(buildCriteriaContext(agent, 'texto sin matriz')).toBe(agent);
  });
});

describe('mergeJudgeVotes', () => {
  const vote = (s1: string, s2: string, detail = 'x') =>
    `## Cobertura de criterios en el código\n- [CA-01] "A" → ${s1}. Detalle: ${detail}. Reglas: RT-01\n- [CA-02] "B" → ${s2}. Detalle: ${detail}. Reglas: ninguna`;

  it('gana la mayoría por criterio', () => {
    const merged = mergeJudgeVotes([
      vote('IMPLEMENTADO', 'PARCIAL'),
      vote('PARCIAL', 'PARCIAL'),
      vote('IMPLEMENTADO', 'SIN EVIDENCIA'),
    ]);
    expect(merged).toContain('[CA-01] "A" → IMPLEMENTADO.');
    expect(merged).toContain('[CA-02] "B" → PARCIAL.');
  });

  it('sin mayoría elige el estado más prudente', () => {
    const merged = mergeJudgeVotes([
      vote('IMPLEMENTADO', 'IMPLEMENTADO'),
      vote('DIFERENTE', 'IMPLEMENTADO'),
      vote('PARCIAL', 'IMPLEMENTADO'),
    ]);
    expect(merged).toContain('[CA-01] "A" → PARCIAL.');
  });

  it('ignora veredictos con distinto número de criterios', () => {
    const odd = '## Cobertura de criterios en el código\n- [CA-01] "A" → SIN EVIDENCIA. Detalle: y';
    const merged = mergeJudgeVotes([vote('IMPLEMENTADO', 'PARCIAL'), odd, vote('IMPLEMENTADO', 'PARCIAL')]);
    expect(merged).toContain('[CA-01] "A" → IMPLEMENTADO.');
    expect(merged).toContain('[CA-02]');
  });
});

describe('validateEquivalences', () => {
  const wrap = (lines: string) =>
    `## Flujo de ejecución real\n- Disparo: pantalla\n\n## Equivalencias de códigos\n${lines}\n\n## Reglas del código\n- [RT-01] (CAMBIO HU) regla`;

  it('conserva la equivalencia cuya evidencia contiene el código y su valor', () => {
    const line =
      '- AMM3 = bloqueo por mora mayor a 3 días. Evidencia: `.blockTypeCode("AMM3") .description("Por días de mora mayor a 3 días")` Fuente: ms_report:Test.java:227';
    expect(validateEquivalences(wrap(line))).toContain(line);
  });

  it('marca no confirmada la deducida por posición (el número no está en la cita)', () => {
    const line =
      '- Modalidad 7 = DFFIS (Factoring de Exportación FCI sin recurso). Evidencia: `MODALITIES_WITHOUT_RECOURSE(Map.of(2, "CSR", 1, "PSR", 5, "DFFIS", 8, "DFFCS"))` Fuente: ProductModalities.java:14';
    const result = validateEquivalences(wrap(line));
    expect(result).toContain('- Modalidad 7 = no confirmada (la evidencia citada no contiene 7).');
    expect(result).toContain('## Reglas del código');
  });

  it('valida por separado cada par de una línea compuesta', () => {
    const line =
      '- Modalidades: 6 = DFUS1, 7 = DFFIS, 8 = no confirmada. Evidencia: `Map.of(0, "CCR", 6, "DFUS1")` y `Map.of(5, "DFFIS")` Fuente: ProductModalities.java:14';
    const result = validateEquivalences(wrap(line));
    expect(result).toContain('- Modalidad 6 = DFUS1. Evidencia:');
    expect(result).toContain('- Modalidad 7 = no confirmada (la evidencia citada no contiene 7).');
    expect(result).toContain('- Modalidad 8 = no confirmada.');
  });

  it('no exige siglas cortas del significado', () => {
    const line =
      '- DV02ME = Devoluciones ME. Evidencia: `DV02ME("Devoluciones moneda extranjera")` Fuente: MaintenanceType.java:30';
    expect(validateEquivalences(wrap(line))).toContain(line);
  });

  it('marca no confirmada la que no cita evidencia literal y respeta las ya no confirmadas', () => {
    const result = validateEquivalences(
      wrap('- BINA = inactividad. Evidencia: ninguna\n- MDSR = no confirmada (sin descripción literal).'),
    );
    expect(result).toContain('- BINA = no confirmada (sin evidencia literal).');
    expect(result).toContain('- MDSR = no confirmada (sin descripción literal).');
  });
});

describe('receta de datos', () => {
  const context =
    '## Resumen técnico\nResumen\n\n## Flujo de ejecución real\n- Disparo: pantalla\n\n## Receta de datos\n- Dato: borrador | Origen: no verificable\n\n## Reglas del código\n- [RT-01] regla';

  it('toma solo las líneas con forma de receta', () => {
    expect(
      recipeLines(
        'Listo:\n- Dato: CxP en COP | Origen: proceso | Cómo crearlo: aplicar pago mayor al saldo\ntexto suelto',
      ),
    ).toBe('- Dato: CxP en COP | Origen: proceso | Cómo crearlo: aplicar pago mayor al saldo');
  });

  it('reemplaza la receta sin tocar las demás secciones', () => {
    const result = replaceSection(context, 'Receta de datos', '- Dato: CxP | Origen: proceso');
    expect(result).toContain('## Receta de datos\n- Dato: CxP | Origen: proceso');
    expect(result).not.toContain('borrador');
    expect(result).toContain('## Reglas del código\n- [RT-01] regla');
  });

  it('agrega la receta tras el flujo si no existía y no cambia nada si llega vacía', () => {
    const withoutRecipe = '## Flujo de ejecución real\n- Disparo: x\n\n## Reglas del código\n- [RT-01] r';
    expect(replaceSection(withoutRecipe, 'Receta de datos', '- Dato: a | b')).toBe(
      '## Flujo de ejecución real\n- Disparo: x\n\n## Receta de datos\n- Dato: a | b\n\n## Reglas del código\n- [RT-01] r',
    );
    expect(replaceSection(context, 'Receta de datos', '')).toBe(context);
  });
});

describe('capas de los cambios de la HU', () => {
  it('clasifica pantalla, servicios y base de datos', () => {
    expect(codeLayer('src/app/maintenance/commission-maintenance.html', 'APP_Front')).toBe('front');
    expect(codeLayer('src/app/maintenance/commission-maintenance.ts', 'APP_Front')).toBe('front');
    expect(codeLayer('src/app/app.routes.ts', 'APP_ms_x')).toBe('front');
    expect(codeLayer('domain/usecase/CreateUseCase.java', 'APP_ms_maintenance')).toBe('back');
    expect(codeLayer('scripts/20261015_alter_tbl.sql', 'APP_SQL')).toBe('bd');
  });

  it('reconoce los archivos de pantalla y excluye sus pruebas', () => {
    expect(isFrontScreenFile('src/app/x/commission-maintenance.html')).toBeTrue();
    expect(isFrontScreenFile('src/app/x/filters.component.ts')).toBeTrue();
    expect(isFrontScreenFile('src/app/x/filters.component.spec.ts')).toBeFalse();
    expect(isFrontScreenFile('src/app/x/maintenance.service.ts')).toBeFalse();
  });

  it('el back grande no deja fuera la pantalla ni la BD al precargar', () => {
    const items = [
      { layer: 'back' as const, size: 9000 },
      { layer: 'back' as const, size: 9000 },
      { layer: 'back' as const, size: 9000 },
      { layer: 'back' as const, size: 9000 },
      { layer: 'front' as const, size: 5000 },
      { layer: 'bd' as const, size: 1000 },
    ];
    const picked = pickPreloadedDiffs(items, 28000);
    expect(picked.has(4)).toBeTrue();
    expect(picked.has(5)).toBeTrue();
    const total = [...picked].reduce((sum, index) => sum + items[index].size, 0);
    expect(total).toBeLessThanOrEqual(28000);
  });

  it('con una sola capa usa todo el presupuesto en el orden recibido', () => {
    const picked = pickPreloadedDiffs(
      [
        { layer: 'back', size: 10000 },
        { layer: 'back', size: 10000 },
        { layer: 'back', size: 10000 },
      ],
      28000,
    );
    expect([...picked]).toEqual([0, 1]);
  });
});

describe('pantallas sin sufijo .component', () => {
  it('el .ts cuyo .html hermano cambió es la pantalla', () => {
    const changed = new Set([
      'src/app/x/commission-maintenance.html',
      'src/app/x/commission-maintenance.ts',
      'src/app/x/maintenance.service.ts',
    ]);
    expect(isFrontScreenFile('src/app/x/commission-maintenance.ts', changed)).toBeTrue();
    expect(isFrontScreenFile('src/app/x/maintenance.service.ts', changed)).toBeFalse();
  });
});

describe('leer otros repos del aplicativo', () => {
  function setup() {
    const readFiles = jasmine.createSpy('readFiles').and.callFake((ref: any, files: any[]) =>
      Promise.resolve(
        files.map((file) => ({
          path: file.path,
          content: `contenido de ${ref.repositoryId}`,
          startLine: file.startLine || 1,
          endLine: 20,
          totalLines: 20,
          truncated: false,
        })),
      ),
    );
    const getTree = jasmine
      .createSpy('getTree')
      .and.returnValue(Promise.resolve({ files: ['/domain/usecase/A.java', '/domain/model/B.java'] }));
    const searchApp = jasmine.createSpy('searchApp').and.returnValue(
      Promise.resolve({
        totalCount: 1,
        limitedTerms: [],
        matches: [
          {
            repositoryName: 'NU0139001_SAF_ms_disbursement',
            branch: 'trunk',
            path: '/domain/usecase/A.java',
            line: 19,
            text: 'class ForeignCurrencyInvoiceRegisterUseCase',
          },
        ],
      }),
    );
    const runner = new CodeAgentRunner({ readFiles, getTree, searchApp } as any);
    const session: any = {
      primaryRef: { project: 'org', repositoryId: 'NU0139001_SAF_ms_maintenance', commit: 'abc' },
      workspaces: [
        {
          name: 'NU0139001_SAF_ms_maintenance',
          ref: { project: 'org', repositoryId: 'NU0139001_SAF_ms_maintenance', commit: 'abc' },
          files: [],
        },
      ],
      branchDiff: null,
      treeFiles: [],
      rankedFiles: [],
      repoTrees: [],
      appScope: { projectId: 'org', repoPrefixes: ['NU0139001_SAF'] },
    };
    const run = (name: string, args: any) => runner.runTool(session, name, args, new Set<string>(), () => {});
    return { readFiles, getTree, run };
  }

  it('read_files con repo de otro microservicio lee ese repo en su rama principal (no el de la HU)', async () => {
    const { readFiles, run } = setup();
    await run('search_app', { terms: ['ForeignCurrencyInvoiceRegisterUseCase'] });
    const out = await run('read_files', {
      repo: 'NU0139001_SAF_ms_disbursement',
      files: [{ path: '/domain/usecase/A.java', start_line: 1, end_line: 40 }],
    });
    expect(readFiles.calls.mostRecent().args[0]).toEqual({
      project: 'org',
      repositoryId: 'NU0139001_SAF_ms_disbursement',
      branch: 'trunk',
    });
    expect(out).toContain('NU0139001_SAF_ms_disbursement:/domain/usecase/A.java');
    expect(out).toContain('contenido de NU0139001_SAF_ms_disbursement');
  });

  it('acepta la ruta como la muestra search_app (REPO:/ruta:línea) aunque no se haya buscado antes', async () => {
    const { readFiles, run } = setup();
    await run('read_files', { files: [{ path: 'NU0139001_SAF_ms_disbursement:/domain/usecase/A.java:19' }] });
    const [ref, files] = readFiles.calls.mostRecent().args;
    expect(ref).toEqual({ project: 'org', repositoryId: 'NU0139001_SAF_ms_disbursement', branch: 'HEAD' });
    expect(files[0].path).toBe('/domain/usecase/A.java');
  });

  it('list_files lista el otro repo; los repos de la HU y los ajenos al aplicativo siguen como antes', async () => {
    const { readFiles, getTree, run } = setup();
    const listed = await run('list_files', { repo: 'NU0139001_SAF_ms_disbursement', contains: 'usecase' });
    expect(getTree).toHaveBeenCalledTimes(1);
    expect(listed).toBe('NU0139001_SAF_ms_disbursement:/domain/usecase/A.java');
    await run('read_files', { repo: 'NU0139001_SAF_ms_maintenance', files: [{ path: '/x.java' }] });
    expect(readFiles.calls.mostRecent().args[0].repositoryId).toBe('NU0139001_SAF_ms_maintenance');
    await run('read_files', { repo: 'otro_repo_cualquiera', files: [{ path: '/x.java' }] });
    expect(readFiles.calls.mostRecent().args[0].repositoryId).toBe('NU0139001_SAF_ms_maintenance');
  });
});
