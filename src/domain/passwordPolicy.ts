export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 12;

export type PasswordReason = 'too_short' | 'too_long' | 'missing_lowercase' | 'missing_uppercase' | 'missing_special';

export type PasswordCheck = { ok: true } | { ok: false; reasons: PasswordReason[] };

// Special means a character that is not a letter, digit or whitespace.
const SPECIAL = /[^\p{L}\p{N}\s]/u;

export function validatePassword(password: unknown): PasswordCheck {
  const value = typeof password === 'string' ? password : '';
  const length = [...value].length;
  const reasons: PasswordReason[] = [];
  if (length < PASSWORD_MIN_LENGTH) reasons.push('too_short');
  if (length > PASSWORD_MAX_LENGTH) reasons.push('too_long');
  if (!/\p{Ll}/u.test(value)) reasons.push('missing_lowercase');
  if (!/\p{Lu}/u.test(value)) reasons.push('missing_uppercase');
  if (!SPECIAL.test(value)) reasons.push('missing_special');
  return reasons.length ? { ok: false, reasons } : { ok: true };
}

const MESSAGES: Record<PasswordReason, string> = {
  too_short: `Tiene que tener al menos ${PASSWORD_MIN_LENGTH} caracteres.`,
  too_long: `Tiene que tener como máximo ${PASSWORD_MAX_LENGTH} caracteres.`,
  missing_lowercase: 'Incluí al menos una letra minúscula.',
  missing_uppercase: 'Incluí al menos una letra mayúscula.',
  missing_special: 'Incluí al menos un carácter especial (por ejemplo ! # $ % &).',
};

export function passwordReasonMessage(reason: PasswordReason): string {
  return MESSAGES[reason];
}

export function passwordReasonMessages(reasons: readonly PasswordReason[]): string[] {
  return reasons.map(passwordReasonMessage);
}
