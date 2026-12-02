import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Authenticated encryption for secrets the server must be able to read back,
 * such as TOTP seeds. AES-256-GCM, a fresh nonce per seal.
 *
 * The associated data binds a ciphertext to the row it belongs to. Someone
 * able to write to the table cannot move one person's sealed secret onto
 * another person's factor: it would fail to open there.
 *
 * The version prefix leaves room to rotate the key: a `v2` would carry a new
 * key, and `v1` values would be re-sealed on next use.
 */
export class SecretBox {
  constructor(private readonly key: Buffer) {
    if (key.length !== 32) {
      throw new RangeError('SecretBox needs a 256-bit key');
    }
  }

  seal(plaintext: Buffer, associatedData: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(associatedData, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return [VERSION, iv, cipher.getAuthTag(), ciphertext]
      .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
      .join('.');
  }

  /** Throws for anything tampered with, sealed under another key, or bound to other data. */
  open(sealed: string, associatedData: string): Buffer {
    const [version, iv, tag, ciphertext, ...rest] = sealed.split('.');
    if (version !== VERSION || !iv || !tag || ciphertext === undefined || rest.length > 0) {
      throw new Error('Not a sealed secret this server can open');
    }
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
    const authTag = Buffer.from(tag, 'base64url');
    if (authTag.length !== TAG_BYTES) {
      throw new Error('Not a sealed secret this server can open');
    }
    decipher.setAuthTag(authTag);
    decipher.setAAD(Buffer.from(associatedData, 'utf8'));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]);
  }
}
