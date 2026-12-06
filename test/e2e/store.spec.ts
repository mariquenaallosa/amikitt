import { expect, test } from '@playwright/test';

test('owner updates catalog and customer completes a pickup order', async ({ page }) => {
  await page.goto('/admin');
  await page.getByLabel('Usuario').fill('superadmin');
  await page.getByLabel('Contraseña').fill('test-password');
  await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === '/api/auth/login' && response.status() === 200),
    page.getByRole('button', { name: 'Entrar' }).click(),
  ]);
  await expect(page.getByRole('button', { name: 'Salir' })).toBeVisible();

  await page.goto('/admin/catalogo');
  await page.getByRole('button', { name: 'Editar Crema de coco' }).click();
  await page.getByLabel('Precio ($)').fill('2600');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByText('Crema de coco guardado.', { exact: true })).toBeVisible();

  await page.route('https://wa.me/**', (route) => route.abort());
  await page.goto('/armar');
  await page.getByRole('radio', { name: 'Coco' }).check();
  await page.getByRole('button', { name: 'Sumar Crema de coco a mi caja' }).click();
  await page.getByRole('link', { name: 'Continuar con el pedido' }).click();
  await page.getByLabel('Tu nombre').fill('Cliente E2E');
  await page.getByLabel('Retiro en Posadas').check();
  await page.getByLabel('Transferencia').check();
  await page.getByRole('button', { name: 'Enviar pedido' }).click();

  await expect(page.getByText('¡Pedido registrado!')).toBeVisible();
  await expect(page.getByText(/^[A-Z0-9-]{6,}$/)).toBeVisible();
});
