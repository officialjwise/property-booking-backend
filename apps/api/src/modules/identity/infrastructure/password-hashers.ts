import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { Logger } from '@nestjs/common';
// Type only: the binding itself is loaded lazily in createPasswordHasher, so a
// missing native build degrades to scrypt instead of crashing at import time.
import type * as Argon2 from 'argon2';
import type { PasswordHasher } from '../domain/ports';

/**
 * Password hashing. ACC-012.
 *
 * Argon2id is the default. A `node:crypto` scrypt fallback exists so the
 * service and its tests still run where the native Argon2 binding cannot be
 * built. Every stored hash is a self-describing PHC string, and the router
 * below verifies whichever algorithm produced it while hashing anything new
 * with the preferred one, which is how parameters change without a reset.
 */

export interface PrefixedPasswordHasher extends PasswordHasher {
  /** The PHC prefix this hasher produces and recognises, for example `$argon2id$`. */
  readonly prefix: string;
}

/* ---------------------------------------------------------------- argon2id */

export interface Argon2idParameters {
  readonly memoryCost: number;
  readonly timeCost: number;
  readonly parallelism: number;
}

/**
 * OWASP's baseline for Argon2id: 19 MiB, two passes, one lane. Raising any of
 * these is safe at any time: existing hashes keep verifying and are upgraded
 * on the next successful sign-in.
 */
export const ARGON2ID_PARAMETERS: Argon2idParameters = Object.freeze({
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
});

type Argon2Binding = typeof Argon2;

export class Argon2idPasswordHasher implements PrefixedPasswordHasher {
  readonly prefix = '$argon2id$';

  constructor(
    private readonly argon2: Argon2Binding,
    private readonly parameters: Argon2idParameters = ARGON2ID_PARAMETERS,
  ) {}

  hash(password: string): Promise<string> {
    return this.argon2.hash(password, { type: this.argon2.argon2id, ...this.parameters });
  }

  async verify(storedHash: string, password: string): Promise<boolean> {
    try {
      return await this.argon2.verify(storedHash, password);
    } catch {
      // A malformed hash is a failed verification, not a 500.
      return false;
    }
  }

  needsRehash(storedHash: string): boolean {
    return this.argon2.needsRehash(storedHash, this.parameters);
  }
}

/* ------------------------------------------------------------------ scrypt */

export interface ScryptParameters {
  /** log2 of N, the CPU and memory cost. */
  readonly logN: number;
  readonly blockSize: number;
  readonly parallelization: number;
}

/** OWASP's recommendation for scrypt: N = 2^17, r = 8, p = 1. */
export const SCRYPT_PARAMETERS: ScryptParameters = Object.freeze({
  logN: 17,
  blockSize: 8,
  parallelization: 1,
});

const SCRYPT_KEY_BYTES = 32;
const SCRYPT_SALT_BYTES = 16;
const SCRYPT_PHC = /^\$scrypt\$ln=(\d+),r=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

export class ScryptPasswordHasher implements PrefixedPasswordHasher {
  readonly prefix = '$scrypt$';

  constructor(private readonly parameters: ScryptParameters = SCRYPT_PARAMETERS) {}

  async hash(password: string): Promise<string> {
    const salt = randomBytes(SCRYPT_SALT_BYTES);
    const key = await scryptAsync(password, salt, this.parameters);
    const { logN, blockSize, parallelization } = this.parameters;
    return `$scrypt$ln=${logN},r=${blockSize},p=${parallelization}$${b64(salt)}$${b64(key)}`;
  }

  async verify(storedHash: string, password: string): Promise<boolean> {
    const parsed = parseScrypt(storedHash);
    if (!parsed) {
      return false;
    }
    const key = await scryptAsync(password, parsed.salt, parsed.parameters);
    return key.length === parsed.key.length && timingSafeEqual(key, parsed.key);
  }

  needsRehash(storedHash: string): boolean {
    const parsed = parseScrypt(storedHash);
    if (!parsed) {
      return true;
    }
    const current = this.parameters;
    return (
      parsed.parameters.logN < current.logN ||
      parsed.parameters.blockSize !== current.blockSize ||
      parsed.parameters.parallelization !== current.parallelization
    );
  }
}

function parseScrypt(
  storedHash: string,
): { parameters: ScryptParameters; salt: Buffer; key: Buffer } | null {
  const match = SCRYPT_PHC.exec(storedHash);
  if (!match) {
    return null;
  }
  const [, logN, blockSize, parallelization, salt, key] = match;
  const parameters = {
    logN: Number(logN),
    blockSize: Number(blockSize),
    parallelization: Number(parallelization),
  };
  // Refuse absurd parameters from a tampered row rather than burn the CPU.
  if (parameters.logN < 1 || parameters.logN > 20 || parameters.blockSize > 32) {
    return null;
  }
  return {
    parameters,
    salt: Buffer.from(salt ?? '', 'base64'),
    key: Buffer.from(key ?? '', 'base64'),
  };
}

function scryptAsync(
  password: string,
  salt: Buffer,
  parameters: ScryptParameters,
): Promise<Buffer> {
  const n = 2 ** parameters.logN;
  const options: ScryptOptions = {
    N: n,
    r: parameters.blockSize,
    p: parameters.parallelization,
    // scrypt needs 128 * N * r bytes; Node's default ceiling is 32 MiB.
    maxmem: 128 * n * parameters.blockSize * 2,
  };
  return new Promise((resolve, reject) => {
    scrypt(password, salt, SCRYPT_KEY_BYTES, options, (error, key) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(key);
    });
  });
}

function b64(buffer: Buffer): string {
  return buffer.toString('base64').replace(/=+$/, '');
}

/* ------------------------------------------------------------------ router */

/**
 * Hashes with the preferred algorithm, verifies with whichever one a stored
 * hash names, and reports a hash from any other algorithm or from weaker
 * parameters as needing a rehash.
 *
 * Passwords are NFKC-normalised here, once, for every algorithm, so a
 * password typed with a composed accent on one device and a decomposed one on
 * another is the same password.
 */
export class RoutingPasswordHasher implements PasswordHasher {
  private readonly all: readonly PrefixedPasswordHasher[];

  constructor(
    private readonly preferred: PrefixedPasswordHasher,
    others: readonly PrefixedPasswordHasher[] = [],
  ) {
    this.all = [preferred, ...others];
  }

  get preferredPrefix(): string {
    return this.preferred.prefix;
  }

  hash(password: string): Promise<string> {
    return this.preferred.hash(password.normalize('NFKC'));
  }

  async verify(storedHash: string, password: string): Promise<boolean> {
    const hasher = this.all.find((candidate) => storedHash.startsWith(candidate.prefix));
    return hasher ? hasher.verify(storedHash, password.normalize('NFKC')) : false;
  }

  needsRehash(storedHash: string): boolean {
    return !storedHash.startsWith(this.preferred.prefix) || this.preferred.needsRehash(storedHash);
  }
}

/**
 * Argon2id when the native binding loads, scrypt otherwise. Hashes made by
 * whichever is not preferred still verify, so falling back never locks
 * anyone out who signed up under scrypt; the reverse is not true, which is
 * why the fallback announces itself loudly.
 */
export async function createPasswordHasher(): Promise<RoutingPasswordHasher> {
  const scryptHasher = new ScryptPasswordHasher();
  try {
    const argon2 = await import('argon2');
    return new RoutingPasswordHasher(new Argon2idPasswordHasher(argon2), [scryptHasher]);
  } catch (error) {
    new Logger('PasswordHasher').warn(
      `Argon2 native binding unavailable, hashing with scrypt. Argon2id hashes cannot be verified ` +
        `until it is restored: ${String(error)}`,
    );
    return new RoutingPasswordHasher(scryptHasher);
  }
}
