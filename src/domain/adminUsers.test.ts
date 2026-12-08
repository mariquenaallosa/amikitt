import { describe, expect, it } from 'vitest';
import { buildPassword, compliantPassword } from '../../test/support/passwords';
import {
  USER_ERROR_MESSAGE,
  canDeactivate,
  canPromote,
  canReactivate,
  canResetPassword,
  passwordChecklist,
  roleLabel,
  sortUsers,
  userErrorMessage,
  userFormFailure,
  usernameError,
} from './adminUsers';
import type { AdminUserRow } from './adminUsers';

const row = (over: Partial<AdminUserRow> = {}): AdminUserRow => ({
  id: 'u1',
  username: 'ana',
  role: 'admin',
  active: 1,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
  ...over,
});
const me = { id: 'me', role: 'superadmin' as const };
const plainAdmin = { id: 'x', role: 'admin' as const };

describe('row action rules', () => {
  it('lets a superadmin deactivate an active admin', () => {
    expect(canDeactivate(me, row())).toBe(true);
  });
  it('never offers self-deactivation', () => {
    expect(canDeactivate(me, row({ id: 'me', role: 'superadmin' }))).toBe(false);
  });
  it('offers deactivating another active superadmin (the server guards the last one)', () => {
    expect(canDeactivate(me, row({ role: 'superadmin' }))).toBe(true);
  });
  it('does not offer deactivating an inactive row', () => {
    expect(canDeactivate(me, row({ active: 0 }))).toBe(false);
  });
  it('offers reactivating only inactive rows', () => {
    expect(canReactivate(me, row({ active: 0 }))).toBe(true);
    expect(canReactivate(me, row({ active: 1 }))).toBe(false);
  });
  it('offers promoting only active admins, never superadmins', () => {
    expect(canPromote(me, row())).toBe(true);
    expect(canPromote(me, row({ active: 0 }))).toBe(false);
    expect(canPromote(me, row({ role: 'superadmin' }))).toBe(false);
    expect(canPromote(me, row({ id: 'me', role: 'superadmin' }))).toBe(false);
  });
  it('offers password reset on every row, own included', () => {
    expect(canResetPassword(me, row())).toBe(true);
    expect(canResetPassword(me, row({ active: 0 }))).toBe(true);
    expect(canResetPassword(me, row({ id: 'me', role: 'superadmin' }))).toBe(true);
  });
  it('offers nothing to a non-superadmin actor', () => {
    const r = row({ active: 0 });
    expect(canDeactivate(plainAdmin, row())).toBe(false);
    expect(canReactivate(plainAdmin, r)).toBe(false);
    expect(canPromote(plainAdmin, row())).toBe(false);
    expect(canResetPassword(plainAdmin, row())).toBe(false);
  });
  it('has no demote rule at all', async () => {
    const mod = await import('./adminUsers');
    expect(Object.keys(mod).some((k) => /demote/i.test(k))).toBe(false);
  });
});

describe('userErrorMessage', () => {
  it.each(Object.keys(USER_ERROR_MESSAGE))('has a Spanish message for %s', (code) => {
    expect(userErrorMessage(code)).toBe(USER_ERROR_MESSAGE[code]);
    expect(userErrorMessage(code).length).toBeGreaterThan(10);
  });
  it('covers every documented API error code', () => {
    for (const code of [
      'invalid_user',
      'invalid_password',
      'username_taken',
      'user_not_found',
      'last_superadmin',
      'superadmin_role_locked',
      'cannot_modify_self',
      'unauthorized',
      'forbidden',
      'origin_mismatch',
    ]) {
      expect(USER_ERROR_MESSAGE[code], code).toBeTruthy();
    }
  });
  it('falls back to a generic message for unknown codes', () => {
    expect(userErrorMessage('boom')).toBe('No pudimos completar la operación. Probá de nuevo.');
  });
});

describe('roleLabel', () => {
  it('labels both roles', () => {
    expect(roleLabel('superadmin')).toBe('Superadministración');
    expect(roleLabel('admin')).toBe('Administración');
  });
});

describe('sortUsers', () => {
  it('puts active first, superadmins before admins, then by username', () => {
    const sorted = sortUsers([
      row({ id: '1', username: 'zeta' }),
      row({ id: '2', username: 'bea', active: 0 }),
      row({ id: '3', username: 'mia', role: 'superadmin' }),
      row({ id: '4', username: 'ana' }),
    ]);
    expect(sorted.map((u) => u.id)).toEqual(['3', '4', '1', '2']);
  });
  it('does not mutate the input', () => {
    const input = [row({ id: '1', username: 'b' }), row({ id: '2', username: 'a' })];
    sortUsers(input);
    expect(input[0]!.id).toBe('1');
  });
});

describe('usernameError', () => {
  it('rejects blank usernames', () => {
    expect(usernameError('   ')).toBe('Ingresá un nombre de usuario.');
  });
  it('accepts a normal one', () => {
    expect(usernameError(' Ana ')).toBe('');
  });
});

describe('passwordChecklist', () => {
  it('marks everything unmet for an empty password', () => {
    expect(passwordChecklist('').map((i) => i.met)).toEqual([false, false, false, false]);
  });
  it('marks everything met for a compliant password', () => {
    expect(passwordChecklist(compliantPassword(10)).every((i) => i.met)).toBe(true);
  });
  it('reports only the missing requirements', () => {
    const items = passwordChecklist(buildPassword({ lower: 6, digits: 3 }));
    expect(items.filter((i) => !i.met).map((i) => i.id)).toEqual(['uppercase', 'special']);
  });
  it('treats too long as an unmet length requirement', () => {
    expect(passwordChecklist(compliantPassword(14)).find((i) => i.id === 'length')!.met).toBe(false);
  });
});

describe('userFormFailure', () => {
  const invalid = { code: 'invalid_password', details: { error: 'invalid_password', reasons: ['too_short', 'missing_special'] } };
  it('targets the password field and lists the server reasons on create', () => {
    const failure = userFormFailure(invalid, 'create');
    expect(failure.field).toBe('password');
    expect(failure.message).toContain('al menos 8 caracteres');
    expect(failure.message).toContain('carácter especial');
  });
  it('targets the password field on reset for any failure', () => {
    expect(userFormFailure(invalid, 'reset').field).toBe('password');
    expect(userFormFailure({ code: 'user_not_found' }, 'reset')).toEqual({ field: 'password', message: userErrorMessage('user_not_found') });
  });
  it('falls back to the generic invalid_password text without usable reasons', () => {
    expect(userFormFailure({ code: 'invalid_password' }, 'create')).toEqual({ field: 'password', message: userErrorMessage('invalid_password') });
    expect(userFormFailure({ code: 'invalid_password', details: { reasons: ['bogus', 3] } }, 'create').message).toBe(userErrorMessage('invalid_password'));
  });
  it('keeps username focus for other create failures', () => {
    expect(userFormFailure({ code: 'username_taken' }, 'create')).toEqual({ field: 'username', message: userErrorMessage('username_taken') });
  });
});
