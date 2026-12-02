import { hkdfSync } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';

/**
 * Keys derived from the configured secrets, one per purpose.
 *
 * HKDF with a distinct label per use means no key ever serves two purposes,
 * and the secret manager still holds one value per secret. Everything here is
 * derived from the refresh secret, so rotating it signs everyone out, voids
 * every emailed link and resets sign-in throttling history: the expected
 * consequences of rotating the secret that guards sessions.
 */
@Injectable()
export class AuthKeys {
  /** Derives emailed and challenge tokens from their row ids. */
  readonly oneTimeTokenKey: Buffer;
  /** MACs refresh tokens. */
  readonly refreshTokenKey: Buffer;
  /** Keys the digest that stands in for an address in `login_attempts`. */
  readonly identifierKey: Buffer;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.oneTimeTokenKey = derive(config.auth.refreshSecret, 'one-time-token');
    this.refreshTokenKey = derive(config.auth.refreshSecret, 'refresh-token');
    this.identifierKey = derive(config.auth.refreshSecret, 'login-identifier');
  }
}

export function derive(secret: string, purpose: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, 'pmtp/auth-keys/v1', purpose, 32));
}
