import { expect, test } from '@fixtures/app.fixture';
import { PLANS_LIST } from '@resources/mocks/plans.mock';

test.describe('Funcionalidad: lista de planes', () => {
  test('Escenario: muestra los planes del usuario', async ({ plansPage }) => {
    await plansPage.mockPlans();
    await plansPage.navigate();
    await expect(plansPage.heading).toBeVisible();
    await expect(plansPage.rows).toHaveCount(PLANS_LIST.length);
  });

  test('Escenario: el buscador filtra por nombre', async ({ plansPage }) => {
    await plansPage.mockPlans();
    await plansPage.navigate();
    await plansPage.search.fill('saldos');
    await expect(plansPage.rows).toHaveCount(1);
    await expect(plansPage.rows.first()).toContainText(/consulta de saldos/i);
  });

  test('Escenario: si falla el servicio, permite reintentar', async ({ plansPage }) => {
    await plansPage.mockPlans({ message: 'fallo' }, 500);
    await plansPage.navigate();
    const retry = plansPage.page.getByRole('button', { name: 'Reintentar' });
    await expect(retry).toBeVisible();

    await plansPage.mockPlans();
    await retry.click();
    await expect(plansPage.rows).toHaveCount(PLANS_LIST.length);
  });
});
