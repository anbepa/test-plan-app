import { Locator, Page } from '@playwright/test';
import { PLANS_SERVICE, PLANS_TITLE } from '@resources/constants/plans.const';
import { PLANS_LIST } from '@resources/mocks/plans.mock';
import { serviceInterceptor } from '@resources/utils/service-interceptor';

export class PlansPage {
  readonly heading: Locator;
  readonly search: Locator;
  readonly rows: Locator;

  constructor(readonly page: Page) {
    this.heading = page.getByRole('heading', { name: PLANS_TITLE });
    this.search = page.getByPlaceholder('Buscar por nombre o HU...');
    this.rows = page.locator('.plans-table tbody tr');
  }

  async navigate(): Promise<void> {
    await this.page.goto('/viewer');
  }

  async mockPlans(json: unknown = PLANS_LIST, status = 200): Promise<void> {
    await serviceInterceptor(this.page, PLANS_SERVICE, json, status);
  }
}
