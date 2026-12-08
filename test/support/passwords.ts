// Test-only password builders. Passwords are assembled at runtime from character
// pools so that no password-shaped literal lives in the source, while each test
// still states its intent (compliant, too short, no uppercase, ...).

const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const DIGITS = '1234567890';
const SPECIAL = '#';

export interface PasswordSpec {
  upper?: number;
  lower?: number;
  special?: number;
  digits?: number;
  /** Rotates every pool so two passwords with the same shape still differ. */
  seed?: number;
  /** Override a pool, e.g. unicode letters or whitespace-only specials. */
  upperChars?: string;
  lowerChars?: string;
  specialChars?: string;
  digitChars?: string;
}

function take(pool: string, count: number, seed: number): string {
  const chars = Array.from(pool);
  return Array.from({ length: count }, (_, i) => chars[(i + seed) % chars.length]).join('');
}

/** Concatenates the requested number of characters per class: upper, lower, special, digits. */
export function buildPassword(spec: PasswordSpec): string {
  const { upper = 0, lower = 0, special = 0, digits = 0, seed = 0 } = spec;
  return (
    take(spec.upperChars ?? UPPER, upper, seed) +
    take(spec.lowerChars ?? LOWER, lower, seed + 1) +
    take(spec.specialChars ?? SPECIAL, special, seed) +
    take(spec.digitChars ?? DIGITS, digits, seed)
  );
}

/** A password of exactly `length` characters with one uppercase, one special, one digit and lowercase for the rest. */
export function compliantPassword(length = 10, seed = 0): string {
  return buildPassword({ upper: 1, lower: length - 3, special: 1, digits: 1, seed });
}
