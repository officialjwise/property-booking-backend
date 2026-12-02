import type { NextFunction, Request, Response } from 'express';

/**
 * Response headers from the OWASP REST Security and Secure Headers cheat
 * sheets, applied to every response the API sends.
 *
 * A JSON API is never meant to be rendered, framed, sniffed as another type
 * or cached by an intermediary, so each header below says so. A route that
 * genuinely wants caching sets its own `Cache-Control`, which replaces the
 * default here. The interactive documentation under `/docs` serves HTML and
 * scripts, so it is exempt from the content security policy.
 */
export function securityHeaders(options: { readonly strictTransport: boolean }) {
  return (request: Request, response: Response, next: NextFunction): void => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'no-referrer');
    if (!request.path.startsWith('/docs')) {
      response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
      response.setHeader('Cache-Control', 'no-store');
    }
    // Only where every request arrives over TLS; on plain HTTP it is ignored
    // at best and misleading at worst.
    if (options.strictTransport) {
      response.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  };
}
