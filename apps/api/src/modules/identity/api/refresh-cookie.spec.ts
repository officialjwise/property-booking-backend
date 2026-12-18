import { ErrorCode } from '@officialjwise/property-booking-contracts';
import type { Request } from 'express';
import type { AppError } from '@/common/errors/app-error';
import { presentedRefreshToken, refreshCookiePath } from './refresh-cookie';

const withCookie = (cookie?: string) =>
  ({ headers: cookie === undefined ? {} : { cookie } }) as Request;

describe('the refresh cookie', () => {
  it('is read from among the other cookies a browser sends', () => {
    expect(presentedRefreshToken(withCookie('theme=dark; pmtp_refresh=abc_-12; lang=en'))).toBe(
      'abc_-12',
    );
    expect(presentedRefreshToken(withCookie('pmtp_refresh=only'))).toBe('only');
  });

  it.each([
    ['no cookie header', undefined],
    ['other cookies only', 'theme=dark; xpmtp_refresh=abc'],
    ['an empty value', 'pmtp_refresh=; theme=dark'],
    ['a name that only starts the same', 'pmtp_refreshed=abc'],
  ])('answers 401 REFRESH_COOKIE_MISSING for %s', (_label, cookie) => {
    expect(() => presentedRefreshToken(withCookie(cookie))).toThrow(
      expect.objectContaining({ code: ErrorCode.REFRESH_COOKIE_MISSING }) as AppError,
    );
  });

  it('belongs to the authentication routes alone', () => {
    expect(refreshCookiePath('api')).toBe('/api/v1/auth');
  });
});
