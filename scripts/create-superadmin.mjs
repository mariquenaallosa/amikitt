import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { stdin, stdout } from 'node:process';

const exec = promisify(execFile);
const pepper = process.env.SESSION_PEPPER;
if (!pepper) throw new Error('SESSION_PEPPER is required');
let muted = false;
const output = new Writable({
  write(chunk, _encoding, callback) {
    if (!muted) stdout.write(chunk);
    callback();
  },
});
const readline = createInterface({ input: stdin, output, terminal: Boolean(stdin.isTTY) });
let directory;
try {
  const username = (await readline.question('Username: ')).trim().toLowerCase();
  stdout.write('Password: ');
  muted = true;
  const password = await readline.question('');
  muted = false;
  stdout.write('\n');
  if (!username || !password) throw new Error('Username and password are required');
  const salt = randomBytes(16).toString('base64');
  const verifier = createHmac('sha256', pepper).update(`${salt}\0${password}`).digest('base64');
  const now = new Date().toISOString();
  const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
  const sql = `INSERT INTO admin_users (id, username, password_scheme, password_salt, password_verifier, role, active, created_at, updated_at, password_changed_at) VALUES (${quote(randomUUID())}, ${quote(username)}, 'hmac-sha256-v1', ${quote(salt)}, ${quote(verifier)}, 'superadmin', 1, ${quote(now)}, ${quote(now)}, ${quote(now)});\n`;
  directory = await mkdtemp(join(tmpdir(), 'amikit-superadmin-'));
  const file = join(directory, 'superadmin.sql');
  await writeFile(file, sql, { mode: 0o600 });
  await exec('npx', ['wrangler', 'd1', 'execute', 'amikit-db', '--remote', '--file', file]);
  stdout.write('Superadmin created.\n');
} finally {
  readline.close();
  if (directory) await rm(directory, { recursive: true, force: true });
}
