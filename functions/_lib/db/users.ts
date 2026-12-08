interface Statement {
  bind(...values: unknown[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

interface Database {
  prepare(query: string): Statement;
  /** D1 runs a batch as one implicit transaction: all statements apply or none do. */
  batch(statements: Statement[]): Promise<unknown[]>;
}

export type AdminRole = 'superadmin' | 'admin';
export interface AdminUser {
  id: string;
  username: string;
  role: AdminRole;
  active: number;
  created_at: string;
  updated_at: string;
}
export interface LoginUser extends AdminUser {
  password_scheme: string;
  password_salt: string;
  password_verifier: string;
}

export async function findUserByUsername(db: Database, username: string): Promise<LoginUser | null> {
  return db.prepare(`SELECT id, username, role, active, password_scheme, password_salt, password_verifier, created_at, updated_at FROM admin_users WHERE username = ?`).bind(username).first<LoginUser>();
}

export async function findUserById(db: Database, id: string): Promise<AdminUser | null> {
  return db.prepare(`SELECT id, username, role, active, created_at, updated_at FROM admin_users WHERE id = ?`).bind(id).first<AdminUser>();
}

export async function listAdminUsers(db: Database): Promise<AdminUser[]> {
  const result = await db.prepare(`SELECT id, username, role, active, created_at, updated_at FROM admin_users ORDER BY username`).all<AdminUser>();
  return result.results;
}

export async function insertAdminUser(db: Database, input: LoginUser): Promise<void> {
  await db.prepare(
    `INSERT INTO admin_users (id, username, password_scheme, password_salt, password_verifier, role, active, created_at, updated_at, password_changed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(input.id, input.username, input.password_scheme, input.password_salt, input.password_verifier, input.role, input.active, input.created_at, input.updated_at, input.updated_at).run();
}

/**
 * Applies only the provided fields. The last-active-superadmin guard and the
 * superadmin role lock (a superadmin can never be demoted) live in the WHERE
 * clause so each check and the write are atomic.
 * When the request deactivates the user (`active: 0`) the same D1 batch (one
 * implicit transaction) also revokes the user's live sessions, so reactivating
 * later cannot revive an old cookie. The revoke is conditioned on the row being
 * inactive afterwards, so a guarded (refused) update revokes nothing, and if the
 * revoke fails the deactivation rolls back with it.
 * Resolves to the number of user rows changed (0 when missing or guarded).
 */
export async function updateAdminUser(db: Database, id: string, input: { username?: string; role?: AdminRole; active?: number; now: string }): Promise<number> {
  const update = db.prepare(
    `UPDATE admin_users
        SET username = COALESCE(?1, username), role = COALESCE(?2, role), active = COALESCE(?3, active), updated_at = ?4
      WHERE id = ?5
        AND NOT (role = 'superadmin' AND ?2 IS NOT NULL AND ?2 <> 'superadmin')
        AND NOT (
          role = 'superadmin' AND active = 1
          AND (COALESCE(?2, role) <> 'superadmin' OR COALESCE(?3, active) <> 1)
          AND (SELECT COUNT(*) FROM admin_users WHERE role = 'superadmin' AND active = 1) <= 1
        )`,
  ).bind(input.username ?? null, input.role ?? null, input.active ?? null, input.now, id);
  const statements = [update];
  if (input.active === 0) {
    statements.push(db.prepare(
      `UPDATE admin_sessions SET revoked_at = ?1
        WHERE user_id = ?2 AND revoked_at IS NULL
          AND EXISTS (SELECT 1 FROM admin_users WHERE id = ?2 AND active = 0)`,
    ).bind(input.now, id));
  }
  const results = await db.batch(statements) as Array<{ meta?: { changes?: number } }>;
  return results[0]?.meta?.changes ?? 0;
}

/**
 * Replaces the password and revokes the user's live sessions in one D1 batch
 * (one implicit transaction), so a failed revoke cannot leave a changed password
 * with live old sessions. `exceptTokenHash` spares the caller's own session.
 */
export async function resetPasswordAndRevokeSessions(
  db: Database,
  id: string,
  input: { scheme: string; salt: string; verifier: string; now: string },
  exceptTokenHash: string | null,
): Promise<void> {
  await db.batch([
    db.prepare(`UPDATE admin_users SET password_scheme = ?, password_salt = ?, password_verifier = ?, password_changed_at = ?, updated_at = ? WHERE id = ?`)
      .bind(input.scheme, input.salt, input.verifier, input.now, input.now, id),
    db.prepare(`UPDATE admin_sessions SET revoked_at = ?1 WHERE user_id = ?2 AND revoked_at IS NULL AND (?3 IS NULL OR token_hash <> ?3)`)
      .bind(input.now, id, exceptTokenHash),
  ]);
}
