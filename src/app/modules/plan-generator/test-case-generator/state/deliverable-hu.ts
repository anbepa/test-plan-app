import { formatScenarioTitles } from '@core/ai/scenario-steps';
import { DetailedTestCase, HUData } from '@domain/models/hu-data.model';
import { GeneratedHu } from './case-generation.store';

/** La HU como la recibe el plan: sin datos de pantalla y con un texto en cada campo vacío. */
export function deliverableHu(hu: GeneratedHu): HUData {
  const detailedTestCases = hu.detailedTestCases.map(({ isExpanded: _, ...tc }): DetailedTestCase => ({
    ...tc,
    title: textOr(tc.title, 'Caso de prueba sin título'),
    preconditions: textOr(tc.preconditions, 'N/A'),
    expectedResults: textOr(tc.expectedResults, 'N/A'),
    steps: tc.steps?.length
      ? tc.steps.map((step) => ({ ...step, accion: textOr(step.accion, 'Acción no definida.') }))
      : [{ numero_paso: 1, accion: 'Pasos no definidos.' }],
  }));
  return {
    ...hu,
    detailedTestCases,
    generatedTestCaseTitles: formatScenarioTitles(detailedTestCases.map(({ title }) => title)),
  };
}

function textOr(text: string | undefined, fallback: string): string {
  return text?.trim() || fallback;
}
