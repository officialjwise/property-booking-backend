import {
  API_VERSION,
  ErrorCode,
  type AuthTokensResponse,
} from '@officialjwise/property-booking-contracts';
import type { CookieOptions, Request, Response } from 'express';
import { AppError } from '@/common/errors/app-error';
import type { IssuedTokens } from '../application/sessions/session-issuer';

/**
 * The refresh token travels only as this cookie, never in a body
 * (ACC-019, ACC-020; the product owner, 2026-12-18), so no script on the
 * page, its own or one injected into it, can read it and keep a session
 * alive elsewhere.
 *
 * - `HttpOnly`, so JavaScript never sees it.
 * - `Secure`, so it never crosses plain HTTP. Browsers treat
 *   `http://localhost` as secure, so local development works.
 * - `SameSite=Strict`. The frontend and the API share a site
 *   (`bytebeaconenterprise.com`), so the browser sends it with the frontend's
 *   own requests, and never with one another site starts. `None` is not
 *   needed, and is not used.
 * - No `Domain`, so it belongs to the API's host alone. It is never sent to
 *   the frontend's host or to any other name under the site.
 * - `Path` is the authentication routes, so no other request carries it.
 *
 * A browser stores it only from a request made with `credentials: 'include'`.
 */
export const REFRESH_COOKIE = 'pmtp_refresh';

export function refreshCookiePath(globalPrefix: string): string {
  return `/${globalPrefix}/${API_VERSION}/auth`;
}

function options(path: string): CookieOptions {
  return { httpOnly: true, secure: true, sameSite: 'strict', path };
}

/**
 * Sets the cookie and returns the body: every field of the token response but
 * the refresh token, named one by one.
 */
export function sendTokens(
  response: Response,
  tokens: IssuedTokens,
  path: string,
): AuthTokensResponse {
  response.cookie(REFRESH_COOKIE, tokens.refreshToken, {
    ...options(path),
    expires: new Date(tokens.refreshTokenExpiresAt),
  });
  return {
    outcome: tokens.outcome,
    tokenType: tokens.tokenType,
    accessToken: tokens.accessToken,
    accessTokenExpiresInSeconds: tokens.accessTokenExpiresInSeconds,
    refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
    sessionId: tokens.sessionId,
    assuranceLevel: tokens.assuranceLevel,
  };
}

/**
 * The refresh token the browser sent. With none, 401 `REFRESH_COOKIE_MISSING`,
 * so a client can tell a request made without `credentials: 'include'` from a
 * session that has ended, though both are answered by signing in again.
 */
export function presentedRefreshToken(request: Request): string {
  for (const pair of (request.headers.cookie ?? '').split(';')) {
    const separator = pair.indexOf('=');
    if (separator > 0 && pair.slice(0, separator).trim() === REFRESH_COOKIE) {
      const value = pair.slice(separator + 1).trim();
      if (value !== '') {
        return value;
      }
    }
  }
  throw new AppError(
    ErrorCode.REFRESH_COOKIE_MISSING,
    'No refresh cookie came with this request. Send it with credentials, or sign in again.',
  );
}

/** Tells the browser to forget the cookie, as signing out does. */
export function clearRefreshCookie(response: Response, path: string): void {
  response.clearCookie(REFRESH_COOKIE, options(path));
}
