/**
 * Cron Worker. It has no D1 binding: it only calls the Pages Function that owns the database.
 * `CRON_SECRET` is a Worker secret (`wrangler secret put CRON_SECRET --config workers/expiration/wrangler.jsonc`)
 * and must match the value stored on Pages.
 */
interface ExpirationEnv {
  APP_URL: string;
  CRON_SECRET: string;
}

async function expire(env: ExpirationEnv): Promise<void> {
  const response = await fetch(`${env.APP_URL}/api/internal/expire`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.CRON_SECRET}` },
  });
  // A non-2xx answer must fail the scheduled execution instead of being ignored.
  if (!response.ok) throw new Error(`Expiration request failed with status ${response.status}`);
}

export default {
  async scheduled(_controller: ScheduledController, env: ExpirationEnv, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(expire(env));
  },
};
