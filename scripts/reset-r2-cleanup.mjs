#!/usr/bin/env node
import { spawnSync } from 'node:child_process';

const [database, bucket] = process.argv.slice(2);
if (!database || !bucket) {
  console.error('Usage: node scripts/reset-r2-cleanup.mjs <d1-database> <r2-bucket>');
  process.exit(1);
}

function run(args) {
  const result = spawnSync('npx', ['wrangler', ...args], { encoding: 'utf8' });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout || 'Wrangler command failed.\n');
    process.exit(result.status ?? 1);
  }
  return result.stdout;
}

function queuedKeys(value) {
  if (Array.isArray(value)) return value.flatMap(queuedKeys);
  if (value && typeof value === 'object') {
    const record = value;
    if (Array.isArray(record.results)) return record.results.flatMap(queuedKeys);
    return typeof record.key === 'string' ? [record.key] : Object.values(record).flatMap(queuedKeys);
  }
  return [];
}

const output = run(['d1', 'execute', database, '--remote', '--json', '--command', "SELECT key FROM r2_cleanup_queue WHERE deleted_at IS NULL ORDER BY created_at, key"]);
const keys = [...new Set(queuedKeys(JSON.parse(output)))];
for (const key of keys) {
  run(['r2', 'object', 'delete', `${bucket}/${key}`, '--remote', '--force']);
  const escapedKey = key.replaceAll("'", "''");
  const now = new Date().toISOString().replaceAll("'", "''");
  run(['d1', 'execute', database, '--remote', '--command', `UPDATE r2_cleanup_queue SET deleted_at = '${now}' WHERE key = '${escapedKey}'`]);
  console.log(`Deleted ${key}`);
}

console.log(`Processed ${keys.length} queued R2 object${keys.length === 1 ? '' : 's'}.`);
