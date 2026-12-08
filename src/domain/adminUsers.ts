import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, passwordReasonMessages, validatePassword } from './passwordPolicy';
import type { PasswordReason } from './passwordPolicy';

export type AdminRole = 'admin' | 'superadmin';

/** A user as returned by `GET /api/admin/users`. */
export interface AdminUserRow {
  id: string;
  username: string;
  role: AdminRole;
  active: 0 | 1;
  created_at: string;
  updated_at: string;
}

/** The signed-in user performing the action. */
export interface UsersActor {
  id: string;
  role: AdminRole;
}

const isSuperadmin = (actor: UsersActor): boolean => actor.role === 'superadmin';

/** A superadmin may deactivate any active account except their own. The server guards the last superadmin. */
export function canDeactivate(actor: UsersActor, user: AdminUserRow): boolean {
  return isSuperadmin(actor) && user.active === 1 && user.id !== actor.id;
}

export function canReactivate(actor: UsersActor, user: AdminUserRow): boolean {
  return isSuperadmin(actor) && user.active === 0;
}

/** Promotion is one-way: a superadmin can never be demoted, so no demote rule exists on purpose. */
export function canPromote(actor: UsersActor, user: AdminUserRow): boolean {
  return isSuperadmin(actor) && user.role === 'admin' && user.active === 1;
}

export function canResetPassword(actor: UsersActor, _user: AdminUserRow): boolean {
  return isSuperadmin(actor);
}

export const USER_ERROR_MESSAGE: Record<string, string> = {
  invalid_user: 'Revisá los datos del usuario: el nombre no puede estar vacío.',
  invalid_password: 'La contraseña no cumple con los requisitos.',
  username_taken: 'Ya existe un usuario con ese nombre. Elegí otro.',
  user_not_found: 'No encontramos ese usuario. Es posible que ya no exista; actualizá la lista.',
  last_superadmin: 'No se puede desactivar al último superadministrador activo.',
  superadmin_role_locked: 'Un superadministrador no puede volver a ser administrador.',
  cannot_modify_self: 'No podés desactivar tu propia cuenta.',
  unauthorized: 'Tu sesión venció. Ingresá de nuevo.',
  forbidden: 'No tenés permiso para hacer esto.',
  origin_mismatch: 'La solicitud fue rechazada por seguridad. Recargá la página e intentá de nuevo.',
};

const GENERIC_ERROR = 'No pudimos completar la operación. Probá de nuevo.';

export function userErrorMessage(code: string): string {
  return USER_ERROR_MESSAGE[code] ?? GENERIC_ERROR;
}

const PASSWORD_REASONS: readonly string[] = ['too_short', 'too_long', 'missing_lowercase', 'missing_uppercase', 'missing_special'];

function serverPasswordReasons(details: unknown): PasswordReason[] {
  const reasons = (details as { reasons?: unknown } | null | undefined)?.reasons;
  return Array.isArray(reasons) ? reasons.filter((r): r is PasswordReason => typeof r === 'string' && PASSWORD_REASONS.includes(r)) : [];
}

/**
 * Maps a failed create/reset call to the form field that should get focus and the
 * Spanish message to show. Password problems always point at the password field;
 * other create failures (e.g. username_taken) keep pointing at the username.
 */
export function userFormFailure(error: { code: string; details?: unknown }, form: 'create' | 'reset'): { field: 'username' | 'password'; message: string } {
  if (error.code === 'invalid_password') {
    const reasons = serverPasswordReasons(error.details);
    return { field: 'password', message: reasons.length ? passwordReasonMessages(reasons).join(' ') : userErrorMessage('invalid_password') };
  }
  return { field: form === 'reset' ? 'password' : 'username', message: userErrorMessage(error.code) };
}

export function roleLabel(role: AdminRole): string {
  return role === 'superadmin' ? 'Superadministración' : 'Administración';
}

/** Active accounts first, then superadmins before admins, then by username. */
export function sortUsers(users: readonly AdminUserRow[]): AdminUserRow[] {
  return [...users].sort(
    (a, b) =>
      b.active - a.active ||
      Number(b.role === 'superadmin') - Number(a.role === 'superadmin') ||
      a.username.localeCompare(b.username, 'es-AR'),
  );
}

/** Mirrors the server rule: trimmed and non-empty. Returns a Spanish message, or '' when valid. */
export function usernameError(username: string): string {
  return username.trim() ? '' : 'Ingresá un nombre de usuario.';
}

export interface PasswordRequirement {
  id: 'length' | 'lowercase' | 'uppercase' | 'special';
  label: string;
  met: boolean;
}

/** Live checklist for the password field; the server stays the authority. */
export function passwordChecklist(password: string): PasswordRequirement[] {
  const check = validatePassword(password);
  const missing = new Set<PasswordReason>(check.ok ? [] : check.reasons);
  return [
    { id: 'length', label: `Entre ${PASSWORD_MIN_LENGTH} y ${PASSWORD_MAX_LENGTH} caracteres`, met: !missing.has('too_short') && !missing.has('too_long') },
    { id: 'lowercase', label: 'Una letra minúscula', met: !missing.has('missing_lowercase') },
    { id: 'uppercase', label: 'Una letra mayúscula', met: !missing.has('missing_uppercase') },
    { id: 'special', label: 'Un carácter especial (por ejemplo ! # $ % &)', met: !missing.has('missing_special') },
  ];
}
