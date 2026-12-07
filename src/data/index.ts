import { ApiRepository } from './apiRepository';
import type { Repository } from './repository';

/** Production repository: the Cloudflare Pages Functions API. */
export function createRepository(): Repository {
  return new ApiRepository('/api');
}

/** Admin repository: same API, but reads the full admin catalog. */
export function createAdminRepository(): Repository & { invalidate(): void } {
  return new ApiRepository('/api', true);
}
