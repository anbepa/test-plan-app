import { DetailedTestCase, TestCaseStep } from '@domain/models/hu-data.model';

const emptyStep = (): TestCaseStep => ({ numero_paso: 1, accion: '' });

/** Pasos numerados de corrido según su lugar en la lista. */
export function renumberSteps(steps: TestCaseStep[]): TestCaseStep[] {
  return steps.map((step, index) => ({ ...step, numero_paso: index + 1 }));
}

/** Pasos con texto, numerados de corrido. */
export function filledSteps(steps: TestCaseStep[] | undefined): TestCaseStep[] {
  return renumberSteps((steps || []).filter((step) => step.accion?.trim()));
}

export function insertStep(steps: TestCaseStep[], index: number): TestCaseStep[] {
  return renumberSteps([...steps.slice(0, index), emptyStep(), ...steps.slice(index)]);
}

/** Quita un paso; si era el único queda uno vacío para seguir escribiendo. */
export function removeStep(steps: TestCaseStep[], index: number): TestCaseStep[] {
  const rest = steps.filter((_, i) => i !== index);
  return rest.length ? renumberSteps(rest) : [emptyStep()];
}

export function moveStep(steps: TestCaseStep[], from: number, to: number): TestCaseStep[] {
  const moved = [...steps];
  moved.splice(to, 0, ...moved.splice(from, 1));
  return renumberSteps(moved);
}

/** Copia independiente del caso: editarla no cambia el original. */
export function cloneCase(testCase: DetailedTestCase): DetailedTestCase {
  return { ...testCase, steps: (testCase.steps || []).map((step) => ({ ...step })) };
}
