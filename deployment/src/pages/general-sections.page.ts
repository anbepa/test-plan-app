import { Locator, Page, Route } from '@playwright/test';
import { TEST_PLAN_SERVICE } from '@resources/constants/general-sections.const';
import { SECTIONS_PLAN, SECTIONS_PLAN_ID } from '@resources/mocks/general-sections.mock';
import { CORS } from '@resources/utils/service-interceptor';

export class GeneralSectionsPage {
  readonly heading: Locator;
  readonly cards: Locator;
  readonly editor: Locator;
  readonly save: Locator;

  constructor(readonly page: Page) {
    this.heading = page.getByTestId('sections-title');
    this.cards = page.getByTestId('sections-card');
    this.editor = page.getByTestId('sections-input-content');
    this.save = page.getByTestId('sections-btn-save');
  }

  card(title: string): Locator {
    return this.cards.filter({ has: this.page.getByTestId('sections-card-title').getByText(title, { exact: true }) });
  }

  text(title: string): Locator {
    return this.card(title).getByTestId('sections-text');
  }

  async edit(title: string): Promise<void> {
    await this.card(title).getByTestId('sections-btn-edit').click();
  }

  async navigate(planId = SECTIONS_PLAN_ID): Promise<void> {
    await this.page.goto(`/viewer/general-sections/${planId}`);
  }

  /** El plan se lee con GET y cada sección se guarda con PATCH sobre la misma tabla. */
  async mockPlan(plan: unknown = SECTIONS_PLAN): Promise<void> {
    await this.page.route(TEST_PLAN_SERVICE, (route: Route) =>
      route.request().method() === 'PATCH'
        ? route.fulfill({ status: 204, headers: CORS })
        : route.fulfill({ status: 200, json: plan, headers: CORS }),
    );
  }
}
