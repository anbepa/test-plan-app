import { Locator, Page } from '@playwright/test';

export class LoginPage {
  readonly heading: Locator;
  readonly username: Locator;
  readonly password: Locator;
  readonly submit: Locator;
  readonly message: Locator;

  constructor(readonly page: Page) {
    this.heading = page.getByRole('heading', { name: 'Iniciar sesión' });
    this.username = page.getByLabel('Nombre de usuario');
    this.password = page.getByLabel('Contraseña');
    this.submit = page.getByRole('button', { name: 'Entrar al espacio de trabajo' });
    this.message = page.locator('.message.error');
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
