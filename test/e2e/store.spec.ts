import { expect, test } from '@playwright/test';

test('owner updates catalog and customer completes a pickup order', async ({ page }) => {
  await page.goto('/admin');
  await page.getByLabel('Usuario').fill('superadmin');
  await page.getByLabel('Contraseña').fill('test-password');
  await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === '/api/auth/login' && response.status() === 200),
    page.getByRole('button', { name: 'Entrar' }).click(),
  ]);
  await page.locator('.ad-avatar-btn').click();
  await expect(page.getByRole('button', { name: 'Salir' })).toBeVisible();

  await page.goto('/admin/catalogo');
  await page.getByRole('button', { name: 'Editar Crema de coco' }).click();
  await page.getByLabel('Precio ($)').fill('2600');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByText('Crema de coco guardado.', { exact: true })).toBeVisible();

  await page.route('https://wa.me/**', (route) => route.abort());
  await page.goto('/armar');
  await page.getByRole('button', { name: 'Elegir opciones Crema de coco' }).click();
  await page.getByRole('button', { name: 'Sumar una unidad de Crema de coco, Coco' }).click();
  await page.getByRole('button', { name: /^Listo/ }).click();
  await page.getByRole('link', { name: 'Continuar con el pedido' }).click();
  await page.getByLabel('Tu nombre').fill('Cliente E2E');
  await page.getByLabel('Retiro en Posadas').check();
  await page.getByLabel('Transferencia').check();
  await page.getByRole('button', { name: 'Enviar pedido' }).click();

  await expect(page.getByText('¡Pedido registrado!')).toBeVisible();
  await expect(page.getByText(/^[A-Z0-9-]{6,}$/)).toBeVisible();
});

test('customer orders repeated and mixed kits with a dedication per box', async ({ page }) => {
  await page.route('https://wa.me/**', (route) => route.abort());
  await page.goto('/kits');

  const mini = page.locator('article.entry').filter({ has: page.getByRole('heading', { name: 'Kit E2E', exact: true }) });
  await mini.getByRole('button', { name: 'Agregar al pedido' }).click();
  await mini.getByRole('button', { name: 'Agregar al pedido' }).click();

  const medio = page.locator('article.entry').filter({ has: page.getByRole('heading', { name: 'Kit Medio E2E', exact: true }) });
  await medio.getByRole('button', { name: 'Agregar al pedido' }).click();

  const cartLink = page.getByRole('button', { name: 'Ver pedido (3 cajas)' });
  await expect(cartLink).toBeVisible();
  const cartBox = await cartLink.boundingBox();
  expect(cartBox).not.toBeNull();
  expect(cartBox!.y).toBeGreaterThan(0);
  expect(cartBox!.y).toBeLessThan(720);

  await page.setViewportSize({ width: 390, height: 844 });
  const cartToggle = page.getByRole('button', { name: /3 cajas/ });
  await expect(cartToggle).toBeVisible();
  await cartToggle.click();
  await expect(page.getByRole('heading', { name: 'Tu pedido' })).toBeVisible();
  await page.getByRole('link', { name: 'Continuar con el pedido' }).click();
  await expect(page.getByRole('heading', { name: 'Completá tu pedido' })).toBeVisible();

  await page.getByLabel(/Caja 1: Kit E2E/).fill('Para vos');
  await page.getByLabel(/Caja 2: Kit E2E/).fill('Gracias');
  await page.getByLabel(/Caja 3: Kit Medio E2E/).fill('Feliz cumple');
  await page.getByLabel('Tu nombre').fill('Cliente E2E');
  await page.getByLabel('Retiro en Posadas').check();
  await page.getByLabel('Transferencia').check();
  await page.getByRole('button', { name: 'Enviar pedido por WhatsApp' }).click();

  await expect(page.getByText('¡Pedido registrado!')).toBeVisible();
  await expect(page.getByText('Dedicatoria: Para vos')).toBeVisible();
  await expect(page.getByText('Dedicatoria: Gracias')).toBeVisible();
  await expect(page.getByText('Dedicatoria: Feliz cumple')).toBeVisible();
  await expect(page.getByText('$17.000').first()).toBeVisible();
});

test('customer combines predefined and personalized kits in one mixed order', async ({ page }) => {
  await page.route('https://wa.me/**', (route) => route.abort());

  await page.goto('/armar');
  await page.getByRole('button', { name: 'Elegir opciones Crema de coco' }).click();
  await page.getByRole('button', { name: 'Sumar una unidad de Crema de coco, Coco' }).click();
  await page.getByRole('button', { name: /^Listo/ }).click();

  await page.goto('/kits');
  const mini = page.locator('article.entry').filter({ has: page.getByRole('heading', { name: 'Kit E2E', exact: true }) });
  await mini.getByRole('button', { name: 'Agregar al pedido' }).click();

  await page.getByRole('button', { name: 'Ver pedido (2 cajas)' }).click();
  await expect(page.getByRole('heading', { name: 'Tu pedido' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Kit personalizado' })).toBeVisible();
  await page.getByRole('link', { name: 'Continuar con el pedido' }).click();

  await expect(page.getByRole('heading', { name: 'Completá tu pedido' })).toBeVisible();
  await expect(page.getByText('Pedido mixto')).toBeVisible();
  await page.getByLabel(/Caja 1: Kit E2E/).fill('Para vos');
  await page.getByLabel(/Dedicatoria de esta caja/).fill('Para la custom');
  await page.getByLabel('Tu nombre').fill('Cliente E2E');
  await page.getByLabel('Retiro en Posadas').check();
  await page.getByLabel('Transferencia').check();
  await page.getByRole('button', { name: 'Enviar pedido por WhatsApp' }).click();

  await expect(page.getByText('¡Pedido registrado!')).toBeVisible();
  await expect(page.getByText('Pedido mixto')).toBeVisible();
  await expect(page.getByText('Dedicatoria: Para vos')).toBeVisible();
  await expect(page.getByText('Dedicatoria: Para la custom')).toBeVisible();
});
