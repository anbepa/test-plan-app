import { expect, test } from '@fixtures/app.fixture';
import { STRATEGY_TITLE, TEST_PLAN_SERVICE } from '@resources/constants/general-sections.const';
import { NEW_STRATEGY, SECTIONS_PLAN } from '@resources/mocks/general-sections.mock';

test.describe('Funcionalidad: secciones generales del plan', () => {
  test.beforeEach(async ({ sectionsPage }) => {
    await sectionsPage.mockPlan();
    await sectionsPage.navigate();
    await expect(sectionsPage.heading).toBeVisible();
  });

  test('Escenario: muestra el contenido guardado de cada sección', async ({ sectionsPage }) => {
    await expect(sectionsPage.cards).toHaveCount(4);
    await expect(sectionsPage.text('Fuera del Alcance')).toHaveText(SECTIONS_PLAN.out_of_scope);
    await expect(sectionsPage.text(STRATEGY_TITLE)).toHaveText(SECTIONS_PLAN.strategy);
    await expect(sectionsPage.text('Limitaciones')).toHaveText(SECTIONS_PLAN.limitations);
    await expect(sectionsPage.text('Supuestos')).toHaveText(SECTIONS_PLAN.assumptions);
  });

  test('Escenario: al guardar envía el texto nuevo de la sección', async ({ sectionsPage }) => {
    await sectionsPage.edit(STRATEGY_TITLE);
    await expect(sectionsPage.editor).toHaveValue(SECTIONS_PLAN.strategy);
    await sectionsPage.editor.fill(NEW_STRATEGY);

    const saved = sectionsPage.page.waitForRequest(
      (request) => request.method() === 'PATCH' && TEST_PLAN_SERVICE.test(request.url()),
    );
    await sectionsPage.save.click();
    const request = await saved;

    expect(request.postDataJSON()).toEqual({ strategy: NEW_STRATEGY });
    expect(new URL(request.url()).searchParams.get('id')).toBe(`eq.${SECTIONS_PLAN.id}`);
    await expect(sectionsPage.text(STRATEGY_TITLE)).toHaveText(NEW_STRATEGY);
  });
});
