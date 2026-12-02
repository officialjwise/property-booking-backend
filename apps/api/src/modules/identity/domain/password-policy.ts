import { emailLocalPart, normaliseEmail } from './email';

/**
 * The password policy. ACC-011.
 *
 * After NIST SP 800-63B: length and a breached-credential check, and no
 * composition rules. "One uppercase, one digit, one symbol" produces
 * `Password1!`, which is in every breach corpus; length is what resists
 * guessing.
 *
 * Twelve is a deliberate middle ground between the long-standing eight and
 * the fifteen that 800-63B revision 4 asks for single-factor passwords: long
 * enough to defeat the common corpus, short enough to type on a phone.
 * The maximum bounds the work a single sign-in can ask the hasher to do.
 */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

/** An email local part shorter than this is too common to be worth refusing. */
const MIN_CONTEXT_FRAGMENT = 4;

export const PasswordViolation = {
  TooShort: 'password_too_short',
  TooLong: 'password_too_long',
  Breached: 'password_breached',
  ContainsEmail: 'password_contains_email',
} as const;
export type PasswordViolation = (typeof PasswordViolation)[keyof typeof PasswordViolation];

export const PASSWORD_VIOLATION_MESSAGES: Readonly<Record<PasswordViolation, string>> = {
  password_too_short: `Use at least ${PASSWORD_MIN_LENGTH} characters.`,
  password_too_long: `Use at most ${PASSWORD_MAX_LENGTH} characters.`,
  password_breached:
    'This password has appeared in a data breach and is not safe to use. Choose another.',
  password_contains_email: 'Do not include your email address in your password.',
};

export interface PasswordContext {
  /** The account's address, if known, so the password cannot simply repeat it. */
  readonly email?: string | null;
}

/** Length in characters a person would count, not UTF-16 code units. */
export function passwordLength(password: string): number {
  return [...password.normalize('NFKC')].length;
}

/**
 * Every violation at once, so a person fixes the password in one attempt.
 * The breached check is injected so this stays a pure function of its inputs.
 */
export function evaluatePasswordPolicy(
  password: string,
  context: PasswordContext,
  isBreached: (password: string) => boolean,
): PasswordViolation[] {
  const violations: PasswordViolation[] = [];
  const length = passwordLength(password);

  if (length < PASSWORD_MIN_LENGTH) {
    violations.push(PasswordViolation.TooShort);
  }
  if (length > PASSWORD_MAX_LENGTH) {
    violations.push(PasswordViolation.TooLong);
  }
  if (context.email) {
    const fragment = emailLocalPart(normaliseEmail(context.email));
    if (
      fragment.length >= MIN_CONTEXT_FRAGMENT &&
      password.normalize('NFKC').toLowerCase().includes(fragment)
    ) {
      violations.push(PasswordViolation.ContainsEmail);
    }
  }
  if (length <= PASSWORD_MAX_LENGTH && isBreached(password)) {
    violations.push(PasswordViolation.Breached);
  }
  return violations;
}
