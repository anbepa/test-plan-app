import { Locator, Page } from '@playwright/test';
import { PLANS_SERVICE } from '@resources/constants/plans.const';
import { PLANS_LIST } from '@resources/mocks/plans.mock';
import { serviceInterceptor } from '@resources/utils/service-interceptor';

export class PlansPage {
  readonly heading: Locator;
  readonly search: Locator;
  readonly rows: Locator;
  readonly retry: Locator;

  constructor(readonly page: Page) {
    this.heading = page.getByTestId('plans-title');
    this.search = page.getByTestId('plans-input-search');
    this.rows = page.getByTestId('plans-row');
    this.retry = page.getByTestId('plans-btn-retry');
  }

  async navigate(): Promise<void> {
    await this.page.goto('/viewer');
  }

  async mockPlans(json: unknown = PLANS_LIST, status = 200): Promise<void> {
    await serviceInterceptor(this.page, PLANS_SERVICE, json, status);
  }
}
