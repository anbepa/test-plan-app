import { expect, test } from '@fixtures/app.fixture';
import { TEST_RUNS_PER_PAGE } from '@resources/constants/test-runs.const';
import { runName, TEST_RUNS_LIST } from '@resources/mocks/test-runs.mock';

const lastPage = Math.ceil(TEST_RUNS_LIST.length / TEST_RUNS_PER_PAGE);
const names = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => runName(from + i));

test.describe('Funcionalidad: corridas de una HU', () => {
  test.beforeEach(async ({ testRunsPage }) => {
    await testRunsPage.mockRuns();
    await testRunsPage.navigate();
    await expect(testRunsPage.heading).toBeVisible();
  });

  test('Escenario: la primera página muestra las corridas más recientes', async ({ testRunsPage }) => {
    await expect(testRunsPage.runNames).toHaveText(names(1, TEST_RUNS_PER_PAGE));
    await expect(testRunsPage.previous).toBeDisabled();
    await expect(testRunsPage.next).toBeEnabled();
  });

  test('Escenario: siguiente muestra la segunda página', async ({ testRunsPage }) => {
    await testRunsPage.next.click();
    await expect(testRunsPage.runNames).toHaveText(names(TEST_RUNS_PER_PAGE + 1, TEST_RUNS_PER_PAGE * 2));
    await expect(testRunsPage.previous).toBeEnabled();
  });

  test('Escenario: en la última página el botón siguiente se apaga', async ({ testRunsPage }) => {
    await testRunsPage.goToPage(lastPage);
    await expect(testRunsPage.runNames).toHaveText(names((lastPage - 1) * TEST_RUNS_PER_PAGE + 1, TEST_RUNS_LIST.length));
    await expect(testRunsPage.rows).toHaveCount(TEST_RUNS_LIST.length - (lastPage - 1) * TEST_RUNS_PER_PAGE);
    await expect(testRunsPage.next).toBeDisabled();
  });
});
