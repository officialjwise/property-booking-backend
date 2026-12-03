import { SetMetadata, type CustomDecorator, type ExecutionContext } from '@nestjs/common';

const SEARCH_RATE_LIMIT_KEY = 'pmtp:search-rate-limit';

/**
 * Applies the `search` throttler (`SEARCH_THROTTLE_LIMIT` requests per
 * window, per address, counted for each route on its own) on top of the
 * default one, to public search and the map. With the page-size and depth caps it is what stops one
 * unauthenticated client walking the whole catalogue (SEA-029).
 */
export const SearchRateLimit = (): CustomDecorator => SetMetadata(SEARCH_RATE_LIMIT_KEY, true);

export function isSearchRoute(context: ExecutionContext): boolean {
  return (
    Reflect.getMetadata(SEARCH_RATE_LIMIT_KEY, context.getHandler()) === true ||
    Reflect.getMetadata(SEARCH_RATE_LIMIT_KEY, context.getClass()) === true
  );
}
