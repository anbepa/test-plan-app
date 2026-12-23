import type { AzureDevOpsImportedUserStory } from '@domain/models/azure-devops.model';
import type { DetailedTestCase, HUData } from '@domain/models/hu-data.model';

/** HU tal como la devuelve la importación desde Azure DevOps. */
export const IMPORTED_HU: AzureDevOpsImportedUserStory = {
  id: 7632264,
  title: 'Consultar saldo de la cuenta',
  nodeName: 'EQU0903 - BRAINSTORM',
  sprint: 'Sprint 249',
  description: 'Como cliente quiero consultar el saldo de mi cuenta para conocer mi dinero disponible.',
  acceptanceCriteria: '1. Se muestra el saldo disponible.\n2. Si la cuenta está bloqueada se informa al cliente.',
};

/** Casos de prueba detallados de una HU (copia nueva en cada llamada). */
export function buildDetailedTestCases(): DetailedTestCase[] {
  return [
    {
      title: 'Consultar saldo con cuenta activa',
      preconditions: 'Cliente autenticado con cuenta activa',
      steps: [
        { numero_paso: 1, accion: 'Ingresar a la consulta de saldo' },
        { numero_paso: 2, accion: 'Seleccionar la cuenta' },
      ],
      expectedResults: 'Se muestra el saldo disponible',
    },
    {
      title: 'Consultar saldo con cuenta bloqueada',
      preconditions: 'Cliente autenticado con cuenta bloqueada',
      steps: [{ numero_paso: 1, accion: 'Ingresar a la consulta de saldo' }],
      expectedResults: 'Se informa que la cuenta está bloqueada',
    },
  ];
}

/** HU generada lista para añadir al plan (copia nueva en cada llamada). */
export function buildHuData(overrides: Partial<HUData> = {}): HUData {
  return {
    id: String(IMPORTED_HU.id),
    title: IMPORTED_HU.title,
    sprint: IMPORTED_HU.sprint,
    originalInput: {
      generationMode: 'text',
      description: IMPORTED_HU.description,
      acceptanceCriteria: IMPORTED_HU.acceptanceCriteria,
      selectedTechnique: 'Automática',
    },
    generatedScope: 'Consulta de saldo de cuentas activas y bloqueadas.',
    generatedTestCaseTitles: 'Consultar saldo con cuenta activa\nConsultar saldo con cuenta bloqueada',
    detailedTestCases: buildDetailedTestCases(),
    ...overrides,
  };
}
