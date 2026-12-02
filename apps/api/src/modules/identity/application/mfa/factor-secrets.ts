import { Injectable } from '@nestjs/common';
import { SecretBox } from '../../infrastructure/secret-box';
import { AuthKeys } from '../../infrastructure/auth-keys';

/**
 * Seals and opens TOTP seeds. The associated data names the factor and its
 * owner, so a sealed seed cannot be copied onto another row and used there.
 */
@Injectable()
export class FactorSecrets {
  private readonly box: SecretBox;

  constructor(keys: AuthKeys) {
    this.box = new SecretBox(keys.totpSecretKey);
  }

  seal(secret: Buffer, factor: { readonly id: string; readonly userId: string }): string {
    return this.box.seal(secret, boundTo(factor));
  }

  open(sealed: string, factor: { readonly id: string; readonly userId: string }): Buffer {
    return this.box.open(sealed, boundTo(factor));
  }
}

function boundTo(factor: { readonly id: string; readonly userId: string }): string {
  return `pmtp.mfa-factor.v1:${factor.id}:${factor.userId}`;
}
