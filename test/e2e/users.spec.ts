import { expect, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import { buildPassword, compliantPassword } from '../support/passwords';

const GOOD_PASSWORD = compliantPassword(9);
const NEW_PASSWORD = compliantPassword(9, 5);
const WEAK_PASSWORD = buildPassword({ lower: 4 });
// Unique per run so a reused local database never collides with earlier runs.
const suffix = Date.now().toString(36);
const adminName = `ana-${suffix}`;
const otherName = `beto-${suffix}`;

async function login(page: Page, username: string, password: string) {
  await page.goto('/admin');
  await page.getByLabel('Usuario').fill(username);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === '/api/auth/login'),
    page.getByRole('button', { name: 'Entrar' }).click(),
  ]);
}

async function loginAsSuperadmin(page: Page) {
  await login(page, 'superadmin', 'test-password');
  await page.locator('.ad-avatar-btn').click();
  await expect(page.getByRole('button', { name: 'Salir' })).toBeVisible();
}

const row = (page: Page, username: string) => page.getByRole('listitem').filter({ has: page.getByText(username, { exact: true }) });

async function createUser(page: Page, username: string, password: string, role?: 'admin' | 'superadmin') {
  await page.getByRole('button', { name: 'Nuevo usuario' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Usuario').fill(username);
  await dialog.getByLabel('Contraseña', { exact: true }).fill(password);
  if (role) await dialog.getByLabel('Rol').selectOption(role);
  await dialog.getByRole('button', { name: 'Crear usuario' }).click();
  return dialog;
}

/** The exact set of action button names in a row; fails if any extra (e.g. a demote) action appears. */
const actionNames = (page: Page, username: string) =>
  row(page, username).getByRole('button').evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label') ?? button.textContent ?? '').sort());

async function newSuperadminPage(browser: Browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await loginAsSuperadmin(page);
  await page.goto('/admin/usuarios');
  await expect(page.getByRole('heading', { name: 'Usuarios', level: 1 })).toBeVisible();
  return { context, page };
}

test.describe.serial('admin users screen', () => {
  test('superadmin sees the list with their own row protected', async ({ browser }) => {
    const { context, page } = await newSuperadminPage(browser);
    await expect(page.getByRole('navigation', { name: 'Administración' }).getByRole('link', { name: 'Usuarios' })).toBeVisible();

    const own = row(page, 'superadmin');
    await expect(own.getByText('vos', { exact: true })).toBeVisible();
    await expect(own.getByRole('button', { name: /^Desactivar/ })).toHaveCount(0);
    await expect(own.getByRole('button', { name: /^Hacer superadmin/ })).toHaveCount(0);
    // A superadmin can never be demoted: the only action on the own row is the password reset.
    expect(await actionNames(page, 'superadmin')).toEqual(['Restablecer contraseña de superadmin']);
    await context.close();
  });

  test('create validates the password policy and rejects duplicates', async ({ browser }) => {
    const { context, page } = await newSuperadminPage(browser);

    const dialog = await createUser(page, adminName, WEAK_PASSWORD);
    await expect(dialog.getByRole('alert')).toContainText('todavía no cumple los requisitos');
    await expect(dialog.getByRole('list', { name: 'Requisitos de la contraseña' })).toContainText('Entre 8 y 12 caracteres');
    await expect(dialog.getByRole('list', { name: 'Requisitos de la contraseña' })).toContainText('falta');
    await expect(row(page, adminName)).toHaveCount(0);

    await dialog.getByLabel('Contraseña', { exact: true }).fill(GOOD_PASSWORD);
    await dialog.getByRole('button', { name: 'Crear usuario' }).click();
    await expect(page.getByText(`Creamos el usuario ${adminName}.`)).toBeVisible();
    await expect(row(page, adminName)).toBeVisible();

    const dup = await createUser(page, adminName, GOOD_PASSWORD);
    await expect(dup.getByRole('alert')).toContainText('Ya existe un usuario con ese nombre');
    await dup.getByRole('button', { name: 'Cancelar' }).click();
    await context.close();
  });

  test('deactivate and reactivate through the confirm dialog', async ({ browser }) => {
    const { context, page } = await newSuperadminPage(browser);
    const target = row(page, adminName);

    await target.getByRole('button', { name: `Desactivar a ${adminName}` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Desactivar', exact: true }).click();
    await expect(page.getByText(`${adminName} quedó desactivado.`)).toBeVisible();
    await expect(row(page, adminName).getByText('Inactivo', { exact: true })).toBeVisible();

    await row(page, adminName).getByRole('button', { name: `Reactivar a ${adminName}` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Reactivar', exact: true }).click();
    await expect(page.getByText(`${adminName} quedó reactivado.`)).toBeVisible();
    await expect(row(page, adminName).getByText('Inactivo', { exact: true })).toHaveCount(0);
    await expect(row(page, adminName).getByText('Activo', { exact: true })).toBeVisible();
    await context.close();
  });

  test('a plain admin signs in without the nav entry and is denied the screen', async ({ page }) => {
    await login(page, adminName, GOOD_PASSWORD);
    await page.locator('.ad-avatar-btn').click();
    await expect(page.getByRole('button', { name: 'Salir' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Administración' }).getByRole('link', { name: 'Usuarios' })).toBeHidden();

    await page.goto('/admin/usuarios');
    await expect(page.getByText('No tenés permiso para ver esta sección')).toBeVisible();
  });

  test('promote an admin to superadmin through the confirm dialog', async ({ browser }) => {
    const { context, page } = await newSuperadminPage(browser);
    await createUser(page, otherName, GOOD_PASSWORD);
    await expect(row(page, otherName)).toBeVisible();

    await row(page, otherName).getByRole('button', { name: `Hacer superadmin a ${otherName}` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Hacer superadmin', exact: true }).click();
    await expect(page.getByText(`${otherName} ahora es superadministración.`)).toBeVisible();
    // Another superadmin offers only reset and deactivate: no demote and no promote.
    expect(await actionNames(page, otherName)).toEqual([`Desactivar a ${otherName}`, `Restablecer contraseña de ${otherName}`]);
    await context.close();
  });

  test('password reset invalidates the old password and the open sessions', async ({ browser }) => {
    const victim = await browser.newContext();
    const victimPage = await victim.newPage();
    await login(victimPage, adminName, GOOD_PASSWORD);
    await victimPage.locator('.ad-avatar-btn').click();
    await expect(victimPage.getByRole('button', { name: 'Salir' })).toBeVisible();

    const { context, page } = await newSuperadminPage(browser);
    await row(page, adminName).getByRole('button', { name: `Restablecer contraseña de ${adminName}` }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Contraseña', { exact: true }).fill(WEAK_PASSWORD);
    await dialog.getByRole('button', { name: 'Guardar contraseña' }).click();
    await expect(dialog.getByRole('alert')).toContainText('todavía no cumple los requisitos');
    await dialog.getByLabel('Contraseña', { exact: true }).fill(NEW_PASSWORD);
    await dialog.getByRole('button', { name: 'Guardar contraseña' }).click();
    await expect(page.getByText(`Restablecimos la contraseña de ${adminName}.`)).toBeVisible();

    // The victim's previously open session is rejected by the server.
    await victimPage.goto('/admin/usuarios');
    await expect(victimPage.getByRole('heading', { name: 'Iniciar sesión' })).toBeVisible();
    await victim.close();

    const oldLogin = await browser.newContext();
    const oldPage = await oldLogin.newPage();
    await login(oldPage, adminName, GOOD_PASSWORD);
    await expect(oldPage.getByText('Usuario o contraseña incorrectos')).toBeVisible();
    await oldLogin.close();

    const newLogin = await browser.newContext();
    const newPage = await newLogin.newPage();
    await login(newPage, adminName, NEW_PASSWORD);
    await newPage.locator('.ad-avatar-btn').click();
    await expect(newPage.getByRole('button', { name: 'Salir' })).toBeVisible();
    await newLogin.close();
    await context.close();
  });
});
