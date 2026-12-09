import { describe, expect, it } from 'vitest';
import { buildPassword, compliantPassword } from '../../test/support/passwords';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, passwordReasonMessage, passwordReasonMessages, validatePassword } from './passwordPolicy';

describe('validatePassword', () => {
  it('accepts a compliant password', () => {
    expect(validatePassword(compliantPassword(10))).toEqual({ ok: true });
  });

  it('enforces length boundaries 7/8/12/13', () => {
    expect(PASSWORD_MIN_LENGTH).toBe(8);
    expect(PASSWORD_MAX_LENGTH).toBe(12);
    expect(validatePassword(compliantPassword(PASSWORD_MIN_LENGTH - 1))).toEqual({ ok: false, reasons: ['too_short'] });
    expect(validatePassword(compliantPassword(PASSWORD_MIN_LENGTH))).toEqual({ ok: true });
    expect(validatePassword(compliantPassword(PASSWORD_MAX_LENGTH))).toEqual({ ok: true });
    expect(validatePassword(compliantPassword(PASSWORD_MAX_LENGTH + 1))).toEqual({ ok: false, reasons: ['too_long'] });
  });

  it('reports each missing class', () => {
    expect(validatePassword(buildPassword({ upper: 7, special: 1, digits: 1 }))).toEqual({ ok: false, reasons: ['missing_lowercase'] });
    expect(validatePassword(buildPassword({ lower: 7, special: 1, digits: 1 }))).toEqual({ ok: false, reasons: ['missing_uppercase'] });
    expect(validatePassword(buildPassword({ upper: 1, lower: 7, digits: 1 }))).toEqual({ ok: false, reasons: ['missing_special'] });
  });

  it('reports multiple reasons in stable order', () => {
    expect(validatePassword(buildPassword({ lower: 3 }))).toEqual({ ok: false, reasons: ['too_short', 'missing_uppercase', 'missing_special'] });
    expect(validatePassword(buildPassword({ digits: 8 }))).toEqual({ ok: false, reasons: ['missing_lowercase', 'missing_uppercase', 'missing_special'] });
  });

  it('does not treat whitespace or digits as special', () => {
    expect(validatePassword(buildPassword({ upper: 1, lower: 5, special: 1, specialChars: ' ', digits: 2 }))).toEqual({ ok: false, reasons: ['missing_special'] });
    expect(validatePassword(buildPassword({ upper: 1, lower: 5, special: 1, specialChars: '\t', digits: 2 }))).toEqual({ ok: false, reasons: ['missing_special'] });
    expect(validatePassword(buildPassword({ upper: 1, lower: 6, digits: 2 }))).toEqual({ ok: false, reasons: ['missing_special'] });
  });

  it('handles unicode letters as letters, not special', () => {
    expect(validatePassword(buildPassword({ upper: 1, upperChars: 'Ñ', lower: 4, lowerChars: 'andú', digits: 4 }))).toEqual({ ok: false, reasons: ['missing_special'] });
    expect(validatePassword(buildPassword({ upper: 4, upperChars: 'ANDÚ', lower: 1, lowerChars: 'ñ', special: 1, digits: 3 }))).toEqual({ ok: true });
    expect(validatePassword(buildPassword({ upper: 1, upperChars: 'Ñ', lower: 4, lowerChars: 'andú', special: 1, digits: 3 }))).toEqual({ ok: true });
  });

  it('rejects non-string input', () => {
    expect(validatePassword(undefined).ok).toBe(false);
  });
});

describe('password messages', () => {
  it('renders Spanish messages per reason', () => {
    expect(passwordReasonMessage('too_short')).toContain('8');
    expect(passwordReasonMessage('too_long')).toContain('12');
    expect(passwordReasonMessages(['missing_uppercase', 'missing_special'])).toHaveLength(2);
  });
});
