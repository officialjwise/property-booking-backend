import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { ErrorCode } from '@officialjwise/property-booking-contracts';
import type { Request } from 'express';
import { AppError } from '@/common/errors/app-error';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { isTrustedOrigin, parseCorsOrigin, type CorsOrigin } from '@/config/cors-origins';

/**
 * ACC-024: the CSRF defence of the routes that set or read the `pmtp_refresh`
 * cookie, the one credential a browser sends by itself.
 *
 * The cookie is `SameSite=Strict`, so a browser that honours it never sends
 * it with a request another site starts. This guard does not rely on that.
 * A browser names the page that made a request: in `Origin`, which it sends
 * with every `POST`, and in `Sec-Fetch-Site`. Neither can be set by a script,
 * so the API refuses, before reading the cookie or the body:
 *
 * - an `Origin` that is neither one `CORS_ORIGINS` trusts nor the API's own,
 *   which also refuses a sibling under the same site that `SameSite` lets by;
 * - `Origin: null`, sent from a sandboxed frame or a redirect chain;
 * - `Sec-Fetch-Site: cross-site` with no `Origin`.
 *
 * A request with neither header comes from a client that is not a browser,
 * which holds its own cookies and cannot be tricked into sending them, and
 * is let through.
 */
@Injectable()
export class RefuseCrossSiteGuard implements CanActivate {
  private readonly trusted: readonly CorsOrigin[];

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.trusted = config.http.corsOrigins.map(parseCorsOrigin);
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (crossSite(request, this.trusted)) {
      throw new AppError(
        ErrorCode.CROSS_SITE_REQUEST_REFUSED,
        'This request came from a page on a site the API does not trust. Call it from the frontend.',
      );
    }
    return true;
  }
}

function crossSite(request: Request, trusted: readonly CorsOrigin[]): boolean {
  const origin = single(request.headers.origin);
  if (origin !== undefined) {
    // `null` is no origin anyone trusts, so it is refused here too.
    return !isTrustedOrigin(origin, trusted) && origin !== ownOrigin(request);
  }
  return single(request.headers['sec-fetch-site'])?.toLowerCase() === 'cross-site';
}

/** The API's own origin as the browser saw it: behind the proxy, its scheme and host. */
function ownOrigin(request: Request): string | undefined {
  const host = request.get('host');
  return host ? `${request.protocol}://${host}` : undefined;
}

function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
