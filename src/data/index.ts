import { ApiRepository } from './apiRepository';
import type { Repository } from './repository';

/** Production repository: the Cloudflare Pages Functions API. */
export function createRepository(): Repository {
  return new ApiRepository('/api');
}
