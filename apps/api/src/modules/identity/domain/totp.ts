import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * TOTP, RFC 6238, over HOTP, RFC 4226. ACC-026, ACC-027.
 *
 * Written here rather than taken from a library: it is a few dozen lines,
 * fully specified, and checked against the RFCs' published test vectors, and
 * it keeps a dependency off the authentication path.
 */

export type HmacAlgorithm = 'sha1' | 'sha256' | 'sha512';

export interface TotpParameters {
  readonly algorithm: HmacAlgorithm;
  readonly digits: number;
  /** The time step, X in RFC 6238. */
  readonly periodSeconds: number;
}

/**
 * What every authenticator app understands: SHA-1, six digits, thirty
 * seconds. SHA-1's weaknesses do not reach HMAC-SHA1 as TOTP uses it.
 */
export const TOTP_DEFAULTS: TotpParameters = Object.freeze({
  algorithm: 'sha1',
  digits: 6,
  periodSeconds: 30,
});

/** RFC 4226 recommends at least 128 bits and suggests 160; 160 is the SHA-1 block. */
export const TOTP_SECRET_BYTES = 20;

/** ACC-027: a code from the step before or after the current one is accepted, no further. */
export const TOTP_DRIFT_STEPS = 1;

/** HOTP(K, C), RFC 4226 section 5.3, with dynamic truncation. */
export function hotp(
  secret: Buffer,
  counter: number,
  digits = TOTP_DEFAULTS.digits,
  algorithm: HmacAlgorithm = TOTP_DEFAULTS.algorithm,
): string {
  if (!Number.isSafeInteger(counter) || counter < 0) {
    throw new RangeError('A HOTP counter is a non-negative integer');
  }
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac(algorithm, secret).update(message).digest();

  const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
  const binary =
    (((mac[offset] ?? 0) & 0x7f) << 24) |
    ((mac[offset + 1] ?? 0) << 16) |
    ((mac[offset + 2] ?? 0) << 8) |
    (mac[offset + 3] ?? 0);
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/** The time step T for an instant, RFC 6238 section 4 with T0 = 0. */
export function timeStep(unixSeconds: number, periodSeconds = TOTP_DEFAULTS.periodSeconds): number {
  return Math.floor(unixSeconds / periodSeconds);
}

export function totp(
  secret: Buffer,
  unixSeconds: number,
  parameters: TotpParameters = TOTP_DEFAULTS,
): string {
  return hotp(
    secret,
    timeStep(unixSeconds, parameters.periodSeconds),
    parameters.digits,
    parameters.algorithm,
  );
}

/**
 * The time step a code matches, within the drift window, or null.
 *
 * The step is returned rather than a yes, because the caller must refuse a
 * second use of the same step or an earlier one (ACC-027): that is a write,
 * and belongs in the database where it can be made atomic.
 */
export function matchTotp(
  secret: Buffer,
  code: string,
  unixSeconds: number,
  parameters: TotpParameters = TOTP_DEFAULTS,
): number | null {
  if (!new RegExp(`^\\d{${parameters.digits}}$`).test(code)) {
    return null;
  }
  const current = timeStep(unixSeconds, parameters.periodSeconds);
  // Every candidate is compared, in constant time, so the response time does
  // not say which step matched.
  let matched: number | null = null;
  for (let offset = -TOTP_DRIFT_STEPS; offset <= TOTP_DRIFT_STEPS; offset += 1) {
    const step = current + offset;
    if (step < 0) {
      continue;
    }
    const expected = hotp(secret, step, parameters.digits, parameters.algorithm);
    if (timingSafeEqual(Buffer.from(expected), Buffer.from(code))) {
      matched = step;
    }
  }
  return matched;
}

/* ------------------------------------------------------------------ base32 */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 base32, unpadded: the form authenticator apps take a secret in. */
export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(encoded: string): Buffer {
  const clean = encoded.replace(/=+$/, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const character of clean) {
    const index = BASE32_ALPHABET.indexOf(character);
    if (index === -1) {
      throw new TypeError('Not base32');
    }
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/**
 * The `otpauth://` URI an authenticator app scans as a QR code. The account
 * label is the email address, so a person with several accounts can tell the
 * entries apart.
 */
export function otpauthUri(input: {
  readonly issuer: string;
  readonly accountName: string;
  readonly secret: Buffer;
  readonly parameters?: TotpParameters;
}): string {
  const parameters = input.parameters ?? TOTP_DEFAULTS;
  const label = `${encodeURIComponent(input.issuer)}:${encodeURIComponent(input.accountName)}`;
  const query = new URLSearchParams({
    secret: base32Encode(input.secret),
    issuer: input.issuer,
    algorithm: parameters.algorithm.toUpperCase(),
    digits: String(parameters.digits),
    period: String(parameters.periodSeconds),
  });
  return `otpauth://totp/${label}?${query.toString()}`;
}
