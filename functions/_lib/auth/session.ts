const encoder = new TextEncoder();
const SESSION_DURATION_MS = 8 * 60 * 60 * 1000;
const SECURE_COOKIE_NAME = '__Host-amikit_session';
const LOCAL_COOKIE_NAME = 'amikit_session';

interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T>(): Promise<T | null>;
  run(): Promise<unknown>;
}

interface Database {
  prepare(query: string): D1Statement;
}

export interface AuthUser {
  id: string;
  username: string;
  role: 'superadmin' | 'admin';
}

interface SessionRow extends AuthUser {
  active: number;
  revoked_at: string | null;
  expires_at: string;
}

export async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

function cookieValue(request: Request): string | null {
  const cookies = request.headers.get('Cookie')?.split(';') ?? [];
  for (const cookie of cookies) {
    const [name, ...value] = cookie.trim().split('=');
    if (name === SECURE_COOKIE_NAME || name === LOCAL_COOKIE_NAME) return value.join('=') || null;
  }
  return null;
}

/** Hashes the presented session token for a targeted server-side session mutation. */
export async function currentSessionHash(request: Request): Promise<string | null> {
  const token = cookieValue(request);
  return token ? sha256(token) : null;
}

export async function createSession(
  db: Database,
  userId: string,
  request: Request,
  now: Date,
): Promise<{ token: string; expiresAt: string }> {
  const token = crypto.randomUUID();
  const expiresAt = new Date(now.getTime() + SESSION_DURATION_MS).toISOString();
  const ip = request.headers.get('CF-Connecting-IP') ?? '';
  const userAgent = request.headers.get('User-Agent') ?? '';
  await db.prepare(
    `INSERT INTO admin_sessions (token_hash, user_id, created_at, expires_at, ip_hash, user_agent)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).bind(await sha256(token), userId, now.toISOString(), expiresAt, await sha256(ip), userAgent).run();
  return { token, expiresAt };
}

export async function readSession(db: Database, request: Request, now: Date): Promise<AuthUser | null> {
  const token = cookieValue(request);
  if (!token) return null;
  const row = await db.prepare(
    `SELECT u.id, u.username, u.role, u.active, s.revoked_at, s.expires_at
     FROM admin_sessions s
     JOIN admin_users u ON u.id = s.user_id
     WHERE s.token_hash = ?`,
  ).bind(await sha256(token)).first<SessionRow>();
  if (!row || row.active !== 1 || row.revoked_at !== null || row.expires_at <= now.toISOString()) return null;
  return { id: row.id, username: row.username, role: row.role };
}

export async function revokeSession(db: Database, token: string, now: Date): Promise<void> {
  await db.prepare(`UPDATE admin_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL`)
    .bind(now.toISOString(), await sha256(token))
    .run();
}

/** Revokes every live session of a user, optionally sparing one token hash (the caller's own session). */
export async function revokeUserSessions(db: Database, userId: string, now: Date, exceptTokenHash: string | null = null): Promise<void> {
  await db.prepare(`UPDATE admin_sessions SET revoked_at = ?1 WHERE user_id = ?2 AND revoked_at IS NULL AND (?3 IS NULL OR token_hash <> ?3)`)
    .bind(now.toISOString(), userId, exceptTokenHash)
    .run();
}

export function sessionCookie(token: string, expiresAt: string, secure: boolean): string {
  const name = secure ? SECURE_COOKIE_NAME : LOCAL_COOKIE_NAME;
  const secureAttribute = secure ? '; Secure' : '';
  return `${name}=${token}; Expires=${new Date(expiresAt).toUTCString()}${secureAttribute}; HttpOnly; SameSite=Lax; Path=/`;
}
