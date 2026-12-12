import { expect, test } from '@playwright/test';

test('the footer links to the terms page and the page covers the shop rules', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('contentinfo').getByRole('link', { name: 'Términos y condiciones' }).click();
  await expect(page).toHaveURL(/\/terminos\/?$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Términos y condiciones' })).toBeVisible();

  for (const section of ['Entrega', 'Pago', 'Cancelaciones', 'Datos personales']) {
    await expect(page.getByRole('heading', { level: 2, name: new RegExp(section) })).toBeVisible();
  }
});

test('the order form links to the terms page without blocking the order', async ({ page }) => {
  await page.goto('/armar');
  await page.getByRole('button', { name: 'Elegir opciones Crema de coco' }).click();
  await page.getByRole('button', { name: 'Sumar una unidad de Crema de coco, Coco' }).click();
  await page.getByRole('button', { name: /^Listo/ }).click();
  await page.getByRole('link', { name: 'Continuar con el pedido' }).click();

  const terms = page.getByRole('main').getByRole('link', { name: 'términos y condiciones' });
  await expect(terms).toHaveAttribute('href', '/terminos');
  // The link is informational: the submit button is not gated by any acceptance checkbox.
  await expect(page.getByRole('checkbox')).toHaveCount(0);
});
