import { Locator, Page } from '@playwright/test';
import { TEST_RUNS_CONTEXT_KEY, TEST_RUNS_SERVICE } from '@resources/constants/test-runs.const';
import { TEST_RUNS_CONTEXT, TEST_RUNS_LIST } from '@resources/mocks/test-runs.mock';
import { serviceInterceptor } from '@resources/utils/service-interceptor';

export class TestRunsPage {
  readonly heading: Locator;
  readonly rows: Locator;
  readonly runNames: Locator;
  readonly previous: Locator;
  readonly next: Locator;
  readonly pages: Locator;

  constructor(readonly page: Page) {
    this.heading = page.getByTestId('runs-title');
    this.rows = page.getByTestId('runs-row');
    this.runNames = this.rows.getByTestId('runs-btn-execute');
    const paginator = page.getByTestId('runs-paginator');
    this.previous = paginator.getByTestId('paginator-btn-prev');
    this.next = paginator.getByTestId('paginator-btn-next');
    this.pages = paginator.getByTestId('paginator-btn-page');
  }

  /** Abre la pantalla con la HU ya elegida, como si se llegara desde el plan. */
  async navigate(context: unknown = TEST_RUNS_CONTEXT): Promise<void> {
    await this.page.addInitScript(
      ([key, value]) => sessionStorage.setItem(key, value),
      [TEST_RUNS_CONTEXT_KEY, JSON.stringify(context)] as const,
    );
    await this.page.goto('/viewer/test-runs');
  }

  async mockRuns(json: unknown = TEST_RUNS_LIST, status = 200): Promise<void> {
    await serviceInterceptor(this.page, TEST_RUNS_SERVICE, json, status);
  }

  async goToPage(n: number): Promise<void> {
    await this.pages.filter({ hasText: new RegExp(`^\\s*${n}\\s*$`) }).click();
  }
}
