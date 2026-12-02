import { createHmac, randomInt } from 'node:crypto';

/**
 * Recovery codes. ACC-028.
 *
 * Ten single-use codes, shown once when they are made and stored only as
 * keyed digests. Each is twenty-four characters, in six groups of four, from
 * an alphabet without the look-alikes (0/O, 1/I/L, U), so it can be read off
 * paper and typed on a phone. That is 120 bits: above the 112 bits OWASP ASVS
 * (2.6.2) asks of a look-up secret kept under a fast hash, so a stolen copy
 * of the table is useless even to someone who also has the key.
 */
export const RECOVERY_CODE_COUNT = 10;

/** Crockford's base32 alphabet: no I, L, O or U. Five bits a character. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const GROUPS = 6;
const GROUP_LENGTH = 4;
const CODE_LENGTH = GROUPS * GROUP_LENGTH;

/** `XXXX-XXXX-XXXX-XXXX-XXXX-XXXX`, from a cryptographically secure source. */
export function generateRecoveryCode(): string {
  let code = '';
  for (let index = 0; index < CODE_LENGTH; index += 1) {
    code += ALPHABET[randomInt(ALPHABET.length)];
  }
  return Array.from({ length: GROUPS }, (_, group) =>
    code.slice(group * GROUP_LENGTH, (group + 1) * GROUP_LENGTH),
  ).join('-');
}

export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  const codes = new Set<string>();
  while (codes.size < count) {
    codes.add(generateRecoveryCode());
  }
  return [...codes];
}

/**
 * What a person typed, in canonical form: case, spaces and hyphens ignored,
 * and the look-alike letters read as the digits they resemble. Null for
 * anything that cannot be a code.
 */
export function normaliseRecoveryCode(input: string): string | null {
  const canonical = input
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (
    canonical.length !== CODE_LENGTH ||
    [...canonical].some((character) => !ALPHABET.includes(character))
  ) {
    return null;
  }
  return canonical;
}

/** Keyed, so a copy of the table alone is not enough to test guesses against. */
export function digestRecoveryCode(key: Buffer, normalisedCode: string): string {
  return createHmac('sha256', key).update(`pmtp.recovery-code.v1:${normalisedCode}`).digest('hex');
}
