import { expect, test } from '@fixtures/app.fixture';
import { serviceInterceptor } from '@resources/utils/service-interceptor';

test.describe('Funcionalidad: ingreso', () => {
  test('Escenario: sin sesión, una ruta protegida pide ingresar', async ({ loginPage }) => {
    await loginPage.page.goto('/viewer');
    await expect(loginPage.page).toHaveURL(/\/auth/);
    await expect(loginPage.heading).toBeVisible();
  });

  test('Escenario: clave incorrecta muestra un mensaje genérico', async ({ loginPage }) => {
    await serviceInterceptor(loginPage.page, /\/rest\/v1\/rpc\/get_email_by_username/, 'pruebas@ejemplo.test');
    await serviceInterceptor(loginPage.page, /\/auth\/v1\/token/, { code: 'invalid_credentials', msg: 'x' }, 400);
    await loginPage.navigate();
    await loginPage.login('usuario_prueba', 'clave-incorrecta');
    await expect(loginPage.message).toHaveText('Usuario o contraseña incorrectos.');
  });
});
