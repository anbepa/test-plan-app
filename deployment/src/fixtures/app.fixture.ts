import { test as base } from '@playwright/test';
import { GeneralSectionsPage } from '@pages/general-sections.page';
import { LoginPage } from '@pages/login.page';
import { PlansPage } from '@pages/plans.page';
import { SettingsPage } from '@pages/settings.page';
import { TestRunsPage } from '@pages/test-runs.page';
import { closeNetwork, startSession } from '@resources/utils/service-interceptor';

interface AppFixtures {
  /** Red cerrada en todas las pruebas, sin tener que pedirla. */
  network: void;
  loginPage: LoginPage;
  /** Pantallas con la sesión ya iniciada. */
  plansPage: PlansPage;
  testRunsPage: TestRunsPage;
  sectionsPage: GeneralSectionsPage;
  settingsPage: SettingsPage;
}

export const test = base.extend<AppFixtures>({
  network: [
    async ({ page }, use) => {
      await closeNetwork(page);
      await use();
    },
    { auto: true },
  ],
  loginPage: async ({ page }, use) => use(new LoginPage(page)),
  plansPage: async ({ page }, use) => {
    await startSession(page);
    await use(new PlansPage(page));
  },
  testRunsPage: async ({ page }, use) => {
    await startSession(page);
    await use(new TestRunsPage(page));
  },
  sectionsPage: async ({ page }, use) => {
    await startSession(page);
    await use(new GeneralSectionsPage(page));
  },
  settingsPage: async ({ page }, use) => {
    await startSession(page);
    await use(new SettingsPage(page));
  },
});

export { expect } from '@playwright/test';
