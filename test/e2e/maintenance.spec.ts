import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

// The responses are mocked on purpose: real maintenance mode is global to the
// shared local database and would break specs that run in parallel.
async function openKits(page: Page, respond: Parameters<Page['route']>[1]) {
  await page.route('**/api/catalog', respond);
  await page.goto('/kits');
}

test('maintenance mode shows the calm card with a retry button', async ({ page }) => {
  await openKits(page, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'maintenance' }) }));
  await expect(page.getByRole('heading', { name: 'Estamos en mantenimiento' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Probar de nuevo' })).toBeVisible();
  await expect(page.getByText('No pudimos cargar los kits')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a gateway error without our code also shows the maintenance card, and retry recovers', async ({ page }) => {
  let healthy = false;
  await openKits(page, (route) => (healthy ? route.continue() : route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' })));
  await expect(page.getByRole('heading', { name: 'Estamos en mantenimiento' })).toBeVisible();
  healthy = true;
  await page.getByRole('button', { name: 'Probar de nuevo' }).click();
  await expect(page.getByRole('heading', { name: 'Estamos en mantenimiento' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'No pudimos cargar los kits' })).toHaveCount(0);
});

test('a network failure keeps the connection message', async ({ page }) => {
  await openKits(page, (route) => route.abort());
  await expect(page.getByText('Revisá tu conexión')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reintentar' })).toBeVisible();
  await expect(page.getByText('Estamos en mantenimiento')).toHaveCount(0);
});
