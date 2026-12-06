interface Statement {
  bind(...values: unknown[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

interface Database { prepare(query: string): Statement; }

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

export async function activeSuperadminCount(db: Database): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS count FROM admin_users WHERE role = 'superadmin' AND active = 1`).first<{ count: number }>();
  return row?.count ?? 0;
}

export async function insertAdminUser(db: Database, input: LoginUser): Promise<void> {
  await db.prepare(
    `INSERT INTO admin_users (id, username, password_scheme, password_salt, password_verifier, role, active, created_at, updated_at, password_changed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(input.id, input.username, input.password_scheme, input.password_salt, input.password_verifier, input.role, input.active, input.created_at, input.updated_at, input.updated_at).run();
}

export async function updateAdminUser(db: Database, id: string, input: { username?: string; role?: AdminRole; active?: number; now: string }): Promise<void> {
  const user = await findUserById(db, id);
  if (!user) return;
  await db.prepare(`UPDATE admin_users SET username = ?, role = ?, active = ?, updated_at = ? WHERE id = ?`)
    .bind(input.username ?? user.username, input.role ?? user.role, input.active ?? user.active, input.now, id).run();
}

export async function updatePassword(db: Database, id: string, input: { scheme: string; salt: string; verifier: string; now: string }): Promise<void> {
  await db.prepare(`UPDATE admin_users SET password_scheme = ?, password_salt = ?, password_verifier = ?, password_changed_at = ?, updated_at = ? WHERE id = ?`)
    .bind(input.scheme, input.salt, input.verifier, input.now, input.now, id).run();
}
