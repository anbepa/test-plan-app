import { expect, test } from '@fixtures/app.fixture';
import {
  SETTINGS_SECTIONS,
  SETTINGS_TITLE,
  TITLE_WITHOUT_HU,
  TITLE_WITHOUT_HU_ERROR,
} from '@resources/constants/settings.const';
import { REPOSITORY_LINK } from '@resources/mocks/settings.mock';

test.describe('Funcionalidad: configuración', () => {
  test.beforeEach(async ({ settingsPage }) => {
    await settingsPage.navigate();
    await expect(settingsPage.heading).toHaveText(SETTINGS_TITLE);
  });

  test('Escenario: carga los paneles de configuración', async ({ settingsPage }) => {
    await expect(settingsPage.toggles).toHaveCount(SETTINGS_SECTIONS.length);
    for (const name of SETTINGS_SECTIONS) {
      await expect(settingsPage.section(name).getByTestId('settings-btn-section-toggle')).toBeVisible();
    }
    const general = await settingsPage.open('general');
    await expect(general).toBeVisible();
    await expect(settingsPage.planTitle).toBeVisible();
  });

  test('Escenario: la plantilla sin {HU} muestra el error y no guarda', async ({ settingsPage }) => {
    await settingsPage.open('general');
    await settingsPage.repositoryLink.fill(REPOSITORY_LINK);
    await settingsPage.planTitle.fill(TITLE_WITHOUT_HU);
    await expect(settingsPage.planTitleError).toHaveText(TITLE_WITHOUT_HU_ERROR);

    const writes = settingsPage.recordWrites();
    await settingsPage.saveGeneral.click();

    // Con la plantilla inválida, guardar se detiene antes de llamar al servicio.
    await expect(settingsPage.generalError).toHaveText(TITLE_WITHOUT_HU_ERROR);
    expect(writes).toEqual([]);
  });
});
