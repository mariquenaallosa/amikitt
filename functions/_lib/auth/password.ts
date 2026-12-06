const encoder = new TextEncoder();

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function fromBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

async function hmac(pepper: string, salt: string, password: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(pepper),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(`${salt}\0${password}`));
  return toBase64(new Uint8Array(signature));
}

export async function createPasswordVerifier(password: string, pepper: string): Promise<{
  salt: string;
  verifier: string;
  scheme: 'hmac-sha256-v1';
}> {
  const salt = toBase64(crypto.getRandomValues(new Uint8Array(16)));
  return { salt, verifier: await hmac(pepper, salt, password), scheme: 'hmac-sha256-v1' };
}

export async function verifyPassword(
  password: string,
  row: { password_salt?: string; salt?: string; password_verifier?: string; verifier?: string; password_scheme?: string; scheme?: string },
  pepper: string,
): Promise<boolean> {
  if ((row.password_scheme ?? row.scheme) !== 'hmac-sha256-v1') return false;

  try {
    const salt = row.password_salt ?? row.salt;
    const verifier = row.password_verifier ?? row.verifier;
    if (!salt || !verifier) return false;
    const candidate = fromBase64(await hmac(pepper, salt, password));
    const expected = fromBase64(verifier);
    if (candidate.length !== expected.length) return false;
    let difference = 0;
    for (let index = 0; index < candidate.length; index += 1) difference |= candidate[index]! ^ expected[index]!;
    return difference === 0;
  } catch {
    return false;
  }
}
