import type { QaChatFile, QaExecutionDesk, QaPlanDesk } from './qa-agent.models';

/** Dobles de prueba del contexto de herramientas (plan, ejecución y archivos del chat). */
export function deskFakes(files: QaChatFile[] = []) {
  return {
    planDesk: jasmine.createSpyObj<QaPlanDesk>('planDesk', ['updateSections', 'updateRisk', 'exportScenarios']),
    execution: jasmine.createSpyObj<QaExecutionDesk>('execution', [
      'listRuns',
      'getRun',
      'createRun',
      'updateResults',
      'evidenceHandoff',
      'generateSerenity',
    ]),
    files: () => files,
  };
}
