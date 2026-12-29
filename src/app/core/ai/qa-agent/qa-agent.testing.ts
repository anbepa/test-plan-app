import type { QaAutomationDesk, QaChatFile, QaExecutionDesk, QaPlanDesk } from './qa-agent.models';

/** Dobles de prueba del contexto de herramientas (plan, ejecución y archivos del chat). */
export function deskFakes(files: QaChatFile[] = []) {
  return {
    planDesk: jasmine.createSpyObj<QaPlanDesk>('planDesk', [
      'readSections',
      'updateSections',
      'updateRisk',
      'exportScenarios',
    ]),
    execution: jasmine.createSpyObj<QaExecutionDesk>('execution', [
      'listRuns',
      'getRun',
      'createRun',
      'updateResults',
      'addEvidence',
      'runHandoff',
      'evidenceHandoff',
      'generateSerenity',
    ]),
    automation: jasmine.createSpyObj<QaAutomationDesk>('automation', [
      'automationIndex',
      'automationTree',
      'automationFile',
      'validateAutomation',
      'automationBuilds',
      'stabilizationResult',
      'createAutomationBranch',
      'commitAutomation',
      'automationPullRequest',
      'runStabilization',
    ]),
    files: () => files,
  };
}
