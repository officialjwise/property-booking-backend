import { hkdfSync } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';

/**
 * Keys derived from the configured secrets, one per purpose.
 *
 * HKDF with a distinct label per use means no key ever serves two purposes,
 * and the secret manager still holds one value per secret.
 *
 * Two families, by how long what they protect lives. Short-lived things
 * derive from the refresh secret, so rotating it signs everyone out, voids
 * every emailed link and resets throttling history: the expected consequences
 * of rotating the secret that guards sessions. Long-lived MFA material derives
 * from its own key, so that a routine session-secret rotation cannot strand
 * every enrolled authenticator.
 */
@Injectable()
export class AuthKeys {
  /** Derives emailed and challenge tokens from their row ids. */
  readonly oneTimeTokenKey: Buffer;
  /** MACs refresh tokens. */
  readonly refreshTokenKey: Buffer;
  /** Keys the digest that stands in for an address in `login_attempts`. */
  readonly identifierKey: Buffer;
  /** Encrypts TOTP secrets at rest. */
  readonly totpSecretKey: Buffer;
  /** Keys recovery code digests. */
  readonly recoveryCodeKey: Buffer;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.oneTimeTokenKey = derive(config.auth.refreshSecret, 'one-time-token');
    this.refreshTokenKey = derive(config.auth.refreshSecret, 'refresh-token');
    this.identifierKey = derive(config.auth.refreshSecret, 'login-identifier');
    this.totpSecretKey = derive(config.auth.mfaEncryptionKey, 'totp-secret');
    this.recoveryCodeKey = derive(config.auth.mfaEncryptionKey, 'recovery-code');
  }
}

export function derive(secret: string, purpose: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, 'pmtp/auth-keys/v1', purpose, 32));
}
