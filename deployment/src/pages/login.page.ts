import { Locator, Page } from '@playwright/test';

export class LoginPage {
  readonly heading: Locator;
  readonly username: Locator;
  readonly password: Locator;
  readonly submit: Locator;
  readonly message: Locator;

  constructor(readonly page: Page) {
    this.heading = page.getByTestId('auth-title');
    this.username = page.getByTestId('auth-input-username');
    this.password = page.getByTestId('auth-input-password');
    this.submit = page.getByTestId('auth-btn-submit');
    this.message = page.getByTestId('auth-error');
  }

  async navigate(): Promise<void> {
    await this.page.goto('/auth');
  }

  async login(username: string, password: string): Promise<void> {
    await this.username.fill(username);
    await this.password.fill(password);
    await this.submit.click();
  }
}
