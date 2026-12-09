-- Per-client rate limit for the public checkout (POST /api/orders).
-- ip_hash is a SHA-256 digest of the client IP; the raw address is never stored.
CREATE TABLE checkout_attempts (
  ip_hash TEXT PRIMARY KEY,
  window_start TEXT NOT NULL,
  count INTEGER NOT NULL CHECK (count >= 0)
);
