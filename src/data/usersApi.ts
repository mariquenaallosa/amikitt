import type { AdminRole, AdminUserRow } from '../domain/adminUsers';
import { apiFetch, apiSend } from './api';

export async function listUsers(): Promise<AdminUserRow[]> {
  const { users } = await apiFetch<{ users: AdminUserRow[] }>('/api/admin/users');
  return users;
}

export async function createUser(input: { username: string; password: string; role: AdminRole }): Promise<AdminUserRow> {
  const { user } = await apiSend<{ user: AdminUserRow }>('/api/admin/users', 'POST', input);
  return user;
}

export async function updateUser(id: string, changes: { username?: string; role?: AdminRole; active?: boolean }): Promise<AdminUserRow> {
  const { user } = await apiSend<{ user: AdminUserRow }>(`/api/admin/users/${encodeURIComponent(id)}`, 'PATCH', changes);
  return user;
}

export async function resetUserPassword(id: string, password: string): Promise<void> {
  await apiSend<{ ok: true }>(`/api/admin/users/${encodeURIComponent(id)}/password`, 'POST', { password });
}
