/**
 * The form an address is compared in. Lookups, uniqueness and sign-in
 * throttling all use this; the address as typed is kept only for display.
 *
 * NFKC folds compatibility characters (a full-width `＠` becomes `@`) so two
 * visually identical addresses cannot become two accounts.
 */
export function normaliseEmail(email: string): string {
  return email.normalize('NFKC').trim().toLowerCase();
}

/** The part before the `@`, used by the password policy's context rule. */
export function emailLocalPart(normalisedEmail: string): string {
  const at = normalisedEmail.lastIndexOf('@');
  return at > 0 ? normalisedEmail.slice(0, at) : normalisedEmail;
}
