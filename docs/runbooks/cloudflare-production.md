# Cloudflare production runbook

Use this runbook to provision, deploy, recover, and verify AmiKit without putting Cloudflare credentials in CI. Run production commands from an authenticated operator workstation, never from a pull-request workflow.

## Quick path

1. Create separate production and preview resources, configure their bindings and secrets, then apply the production migration.
2. Create the first superadmin and deploy Pages followed by the expiration Worker.
3. Smoke-test the customer and admin flow; verify the expiration cron health before opening customer traffic.

## Before the first deploy

### 1. Create isolated resources and bindings

Create one D1 database and R2 bucket for production, plus separate D1 and R2 resources for preview. Bindings are declared in `wrangler.jsonc` (top level is production, `env.preview` is preview), which is the source of truth: do not configure them in the Cloudflare dashboard. Put each created D1 `database_id` in that file. The two environments use the same binding names:

| Pages environment | D1 binding | R2 binding | Resource rule |
| --- | --- | --- | --- |
| Production | `DB` | `IMAGES` | Production D1 and production R2 only |
| Preview | `DB` | `IMAGES` | Separate preview D1 and preview R2 only |

Do not point preview at production data or images. Record the production D1 database name as `amikit-db` before running the commands below.

### 2. Set runtime secrets

Generate a Pages session pepper and a separate cron secret locally:

```bash
openssl rand -base64 48
openssl rand -base64 48
```

Set the first value as `SESSION_PEPPER` and the second as `CRON_SECRET` on Pages. Set that exact same cron value on the expiration Worker:

```bash
wrangler pages secret put SESSION_PEPPER
wrangler pages secret put CRON_SECRET
npx wrangler secret put CRON_SECRET --config workers/expiration/wrangler.jsonc
```

`APP_URL` is a public URL, not a secret. Set it to the production Pages URL in `workers/expiration/wrangler.jsonc` before deploying the Worker; its current value is `https://amikit.pages.dev`. Keep it aligned with the actual production Pages hostname.

### 3. Migrate and create the first superadmin

Apply the production D1 migration:

```bash
npx wrangler d1 migrations apply amikit-db --remote
```

Then run the bootstrap script with the production `SESSION_PEPPER` available only in the operator shell:

```bash
SESSION_PEPPER='<production-session-pepper>' npm run admin:create
```

The script prompts for the initial username and password and writes directly to the remote production D1 database. Do not put the pepper or password in shell history, CI, or a committed file.

## Checkout rate limit

Public checkout (`POST /api/orders`) accepts **5 new orders per client IP per hour**. The sixth gets HTTP 429 with `Retry-After` and the error `too_many_orders`. Retries of an order that already exists (same idempotency key) are never counted and still return that order. Orders rejected for stock, validation, or maintenance do not use a slot. IPs are stored only as SHA-256 hashes.

**Deploy order:** migration `0002_checkout_attempts.sql` must be applied to the production D1 **and** the preview D1 *before* deploying this version. Without the `checkout_attempts` table every checkout fails with a 500.

```bash
npx wrangler d1 migrations apply amikit-db --remote
```

Inspect current buckets (hashes only, newest first):

```sql
SELECT ip_hash, window_start, count FROM checkout_attempts ORDER BY window_start DESC LIMIT 20;
```

A `count` of 6 means the IP is blocked until `window_start` plus one hour. To unblock everyone in an emergency, clear the table; it only holds rate-limit counters:

```sql
DELETE FROM checkout_attempts;
```

Customers behind a shared IP (office, school, public wifi) share one bucket, so a busy shared network can hit the limit sooner. Requests without a `CF-Connecting-IP` header share a single `unknown` bucket.

## Manage admin users

Superadmins manage admin accounts at `/admin/usuarios`. Plain `admin` users do not see the nav entry and the screen shows a "no permission" notice.

- **Password policy:** 8 to 12 characters with at least one lowercase letter, one uppercase letter, and one special character. It applies when creating a user and when resetting a password. Login does not check it, so passwords created before the policy existed keep working.
- **Roles:** an `admin` can be promoted to `superadmin`, but a superadmin can never be demoted through the API (`superadmin_role_locked`).
- **Deactivation:** a superadmin cannot deactivate their own account. The last active superadmin is also protected.
- **Password reset:** resetting a password ends that user's other sessions. When a superadmin resets their own password, their current session is kept.
- **Bootstrap only:** `npm run admin:create` exists to create the first superadmin. It does **not** enforce the password policy, so choose a compliant password yourself or reset it from the screen afterwards.

## Deploy

### 4. Deploy Pages

```bash
npm run build && npx wrangler pages deploy dist
```

Confirm the deployment targets the intended Pages project and production branch. Configure preview deployments to use the preview `DB`, `IMAGES`, `SESSION_PEPPER`, and `CRON_SECRET` bindings.

### 5. Deploy the expiration Worker

After confirming `APP_URL` is the production Pages URL, deploy the scheduled expiration Worker:

```bash
npx wrangler deploy --config workers/expiration/wrangler.jsonc
```

The Worker runs once a day at 02:59 UTC (23:59 Argentina) and calls the Pages expiration endpoint with `CRON_SECRET`.

## Backup and restore

### 6. Export before risky changes

Before schema changes, bulk maintenance, or a manual recovery, export D1:

```bash
npx wrangler d1 export amikit-db --remote --output backup-YYYY-MM-DD.sql
```

Store the export in approved protected backup storage. Verify that the file is non-empty and names the intended production database.

### 7. Restore only after a drill

First import the export into a temporary D1 database and verify the tables and representative records there. Only after that restore drill succeeds, restore production if it is explicitly required:

```bash
npx wrangler d1 execute amikit-db --remote --file backup-YYYY-MM-DD.sql
```

This is a destructive production operation. Pause customer traffic with maintenance mode, confirm the backup identity, and obtain the required operational approval before running it.

## Launch verification

### 8. Smoke test the released site

Run this path against the production Pages URL:

- [ ] Log in as an admin.
- [ ] As a superadmin, open `/admin/usuarios` and confirm the user list loads.
- [ ] Edit a catalog item and verify the public catalog refreshes with the change.
- [ ] Create a checkout and complete the WhatsApp handoff.
- [ ] Confirm migration `0002_checkout_attempts.sql` was applied (checkout would fail otherwise) and that the checkout above succeeded.
- [ ] Confirm the order in admin, deliver it, and verify stock changed as expected.
- [ ] Turn maintenance mode **off** before opening customer traffic.

If the public catalog, checkout, or admin confirmation fails, stop the launch and use the deployment and database evidence above before retrying.

### 9. Check cron health

Inspect `cron_runs` and require the most recent successful run to be no more than 30 minutes old:

```sql
SELECT started_at, finished_at, status, error_message
FROM cron_runs
ORDER BY started_at DESC
LIMIT 10;
```

A stale or non-`ok` run means the scheduled expiration path is unhealthy. Surface the operational warning, check the Worker deployment, `APP_URL`, and matching `CRON_SECRET`, then follow the incident procedure before relying on automatic reservation expiry.

## Pull-request CI

GitHub Actions runs dependency installation, unit and Worker tests, Astro validation, and the production build. It deliberately has no Cloudflare credentials, remote database access, deployment command, or secret injection.
