const WINDOW_MS = 15 * 60 * 1000;

interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T>(): Promise<T | null>;
  run(): Promise<unknown>;
}

interface Database {
  prepare(query: string): D1Statement;
}

type AttemptScope = 'username' | 'ip';

interface AttemptRow {
  window_start: string;
  failures: number;
  blocked_until: string | null;
}

export async function consumeLoginAttempt(
  db: Database,
  scope: AttemptScope,
  identifier: string,
  now: Date,
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const nowIso = now.toISOString();
  const row = await db.prepare(
    `SELECT window_start, failures, blocked_until FROM auth_attempts WHERE scope = ? AND identifier = ?`,
  ).bind(scope, identifier).first<AttemptRow>();
  if (row?.blocked_until && row.blocked_until > nowIso) {
    return { allowed: false, retryAfterSeconds: Math.ceil((Date.parse(row.blocked_until) - now.getTime()) / 1000) };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export async function recordLoginFailure(db: Database, scope: AttemptScope, identifier: string, now: Date): Promise<void> {
  const nowIso = now.toISOString();
  const threshold = scope === 'username' ? 5 : 20;
  const blockedUntil = new Date(now.getTime() + WINDOW_MS).toISOString();
  await db.prepare(
    `INSERT INTO auth_attempts (scope, identifier, window_start, failures, blocked_until)
     VALUES (?, ?, ?, 1, NULL)
     ON CONFLICT(scope, identifier) DO UPDATE SET
       window_start = CASE
         WHEN ROUND((julianday(excluded.window_start) - julianday(auth_attempts.window_start)) * 86400000.0) >= 900000
           THEN excluded.window_start
         ELSE auth_attempts.window_start
       END,
       failures = CASE
         WHEN ROUND((julianday(excluded.window_start) - julianday(auth_attempts.window_start)) * 86400000.0) >= 900000
           THEN 1
         ELSE auth_attempts.failures + 1
       END,
       blocked_until = CASE
         WHEN (CASE
           WHEN ROUND((julianday(excluded.window_start) - julianday(auth_attempts.window_start)) * 86400000.0) >= 900000
             THEN 1
           ELSE auth_attempts.failures + 1
         END) >= ? THEN ?
         ELSE NULL
       END`,
  ).bind(scope, identifier, nowIso, threshold, blockedUntil).run();
}

export async function clearLoginFailures(db: Database, scope: 'username', identifier: string): Promise<void> {
  await db.prepare(`DELETE FROM auth_attempts WHERE scope = ? AND identifier = ?`).bind(scope, identifier).run();
}
