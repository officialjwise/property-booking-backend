import { randomBytes } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { PASSWORD_HASHER, type PasswordHasher } from '../../domain/ports';

/**
 * Checks a password in constant work, whether or not there is a credential to
 * check it against. ACC-014.
 *
 * An unknown address, an unverified account and a wrong password must cost
 * the same, or the response time says which one it was. When there is no
 * stored hash the password is verified against a dummy hash made with the
 * same algorithm and parameters, and the answer is discarded.
 */
@Injectable()
export class CredentialVerifier implements OnModuleInit {
  private dummyHash: Promise<string> | undefined;

  constructor(@Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher) {}

  /** Made at startup, so the first unknown-address request is not the slow one. */
  async onModuleInit(): Promise<void> {
    await this.dummy();
  }

  async verify(storedHash: string | null, password: string): Promise<boolean> {
    if (storedHash === null) {
      await this.hasher.verify(await this.dummy(), password);
      return false;
    }
    return this.hasher.verify(storedHash, password);
  }

  private dummy(): Promise<string> {
    this.dummyHash ??= this.hasher.hash(randomBytes(32).toString('base64url'));
    return this.dummyHash;
  }
}
