import { Locator, Page } from '@playwright/test';
import { DATA_SERVICE } from '@resources/constants/settings.const';

export class SettingsPage {
  readonly heading: Locator;
  readonly toggles: Locator;
  readonly planTitle: Locator;
  readonly planTitleError: Locator;
  readonly repositoryLink: Locator;
  readonly saveGeneral: Locator;
  readonly generalError: Locator;

  constructor(readonly page: Page) {
    this.heading = page.getByTestId('settings-title');
    this.toggles = page.getByTestId('settings-btn-section-toggle');
    this.planTitle = page.getByTestId('settings-input-plan-title');
    this.planTitleError = page.getByTestId('settings-plan-title-error');
    this.repositoryLink = page.getByTestId('settings-input-repository-link');
    this.saveGeneral = page.getByTestId('settings-btn-save-general');
    this.generalError = page.getByTestId('settings-general-error');
  }

  section(name: string): Locator {
    return this.page.getByTestId(`settings-section-${name}`);
  }

  async navigate(): Promise<void> {
    await this.page.goto('/configuracion');
  }

  async open(name: string): Promise<Locator> {
    const section = this.section(name);
    await section.getByTestId('settings-btn-section-toggle').click();
    return section.getByTestId('settings-section-panel');
  }

  /** Anota cada escritura a la base de datos desde este momento. */
  recordWrites(): string[] {
    const writes: string[] = [];
    this.page.on('request', (request) => {
      if (request.method() !== 'GET' && request.method() !== 'OPTIONS' && DATA_SERVICE.test(request.url())) {
        writes.push(`${request.method()} ${request.url()}`);
      }
    });
    return writes;
  }
}
