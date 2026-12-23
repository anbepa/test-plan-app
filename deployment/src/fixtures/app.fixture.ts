import { test as base } from '@playwright/test';
import { LoginPage } from '@pages/login.page';
import { PlansPage } from '@pages/plans.page';
import { closeNetwork, startSession } from '@resources/utils/service-interceptor';

interface AppFixtures {
  /** Red cerrada en todas las pruebas, sin tener que pedirla. */
  network: void;
  loginPage: LoginPage;
  /** Pantalla de planes con la sesión ya iniciada. */
  plansPage: PlansPage;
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
});

export { expect } from '@playwright/test';
