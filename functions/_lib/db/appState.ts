interface Statement {
  bind(...values: unknown[]): Statement;
  first<T>(): Promise<T | null>;
}

interface Database { prepare(query: string): Statement; }

export async function isMaintenance(db: Database): Promise<boolean> {
  const row = await db.prepare(`SELECT value FROM app_state WHERE key = ?`).bind('maintenance_mode').first<{ value: string }>();
  return row?.value === 'on';
}
