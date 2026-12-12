// One command for a fully local AmiKit: build, local D1 (migrate + demo data), and the Pages dev server.
// Nothing here touches Cloudflare: every wrangler call uses --local and the state lives in .wrangler/dev-state.
//
//   npm run dev:local              build, prepare the database, serve on http://localhost:8789
//   npm run dev:local -- --reset   wipe the local database first
//   npm run dev:local -- --no-build  skip `astro build` (reuse dist/)
//   PORT=9000 npm run dev:local    another port
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const args = new Set(process.argv.slice(2));
const root = resolve(import.meta.dirname, '..');
const state = join(root, '.wrangler', 'dev-state');
const port = process.env.PORT ?? '8789';
const wranglerArgs = ['--local', '--config', 'wrangler.test.jsonc', '--persist-to', state];

function run(label, command, commandArgs) {
  console.log(`\n▸ ${label}`);
  const result = spawnSync(command, commandArgs, { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(`\n✖ "${label}" failed.`);
    process.exit(result.status ?? 1);
  }
}

const quote = (value) => (value == null ? 'NULL' : typeof value === 'number' ? String(value) : `'${String(value).replaceAll("'", "''")}'`);

/** Demo catalog from src/data/seed.json as idempotent SQL (INSERT OR IGNORE: reruns never overwrite local edits). */
function seedSql() {
  const seed = JSON.parse(readFileSync(join(root, 'src/data/seed.json'), 'utf8'));
  const now = quote(new Date().toISOString());
  const rows = [];
  for (const product of seed.products) {
    rows.push(
      `INSERT OR IGNORE INTO products (id, name, description, price, active, created_at, updated_at) VALUES (${quote(product.id)}, ${quote(product.name)}, ${quote(product.description)}, ${product.price}, ${product.active ? 1 : 0}, ${now}, ${now});`,
    );
    (product.variants ?? []).forEach((variant, index) =>
      rows.push(
        `INSERT OR IGNORE INTO variants (id, product_id, label, stock, reserved, active, sort_order) VALUES (${quote(variant.id)}, ${quote(product.id)}, ${quote(variant.label)}, ${variant.stock}, ${variant.reserved ?? 0}, 1, ${index});`,
      ),
    );
  }
  for (const kit of seed.kits) {
    rows.push(
      `INSERT OR IGNORE INTO kits (id, name, size, price, active, season, description, max_units, created_at, updated_at) VALUES (${quote(kit.id)}, ${quote(kit.name)}, ${quote(kit.size)}, ${kit.price}, ${kit.active ? 1 : 0}, ${quote(kit.season)}, ${quote(kit.description)}, ${quote(kit.maxUnits)}, ${now}, ${now});`,
    );
  }
  for (const item of seed.kitItems) {
    rows.push(`INSERT OR IGNORE INTO kit_items (kit_id, product_id, quantity) VALUES (${quote(item.kitId)}, ${quote(item.productId)}, ${item.quantity});`);
  }
  return rows.join('\n');
}

if (args.has('--reset')) {
  console.log('▸ Resetting the local database');
  rmSync(state, { recursive: true, force: true });
}

if (!args.has('--no-build')) run('Building the site (astro build)', 'npx', ['astro', 'build']);

run('Applying migrations to the local database', 'npx', ['wrangler', 'd1', 'migrations', 'apply', 'amikit-test', ...wranglerArgs]);

const scratch = mkdtempSync(join(tmpdir(), 'amikit-seed-'));
try {
  const file = join(scratch, 'seed.sql');
  writeFileSync(file, seedSql());
  run('Loading demo data (kits, products, stock)', 'npx', ['wrangler', 'd1', 'execute', 'amikit-test', ...wranglerArgs, '--file', file]);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

console.log(`\n▸ Serving on http://localhost:${port}  (Ctrl+C to stop)\n`);
const server = spawn(
  'npx',
  [
    'wrangler', 'pages', 'dev', 'dist',
    '--persist-to', state,
    '--port', port,
    '--compatibility-date', '2026-11-30',
    '--compatibility-flag', 'nodejs_compat',
    '--d1', 'DB=00000000-0000-0000-0000-000000000001',
    '--r2', 'IMAGES=amikit-test-images',
    '--binding', 'ENVIRONMENT=test',
    '--binding', 'SESSION_PEPPER=test-pepper-with-at-least-32-bytes',
    '--binding', 'CRON_SECRET=test-cron-secret-with-at-least-32-bytes',
  ],
  { cwd: root, stdio: 'inherit' },
);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill(signal));
server.on('exit', (code) => process.exit(code ?? 0));
