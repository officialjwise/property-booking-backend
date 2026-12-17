/**
 * Ports the identity module depends on. Each has a production adapter and a
 * deterministic implementation the test suites use; no provider type crosses
 * this line.
 */

/**
 * Produces and checks password hashes. The stored hash is a self-describing
 * PHC string whose prefix names the algorithm, so hashes from an earlier
 * algorithm or parameter set keep verifying while new ones use the current
 * policy. ACC-012.
 */
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(storedHash: string, password: string): Promise<boolean>;
  /** True when the hash was produced by another algorithm or weaker parameters. */
  needsRehash(storedHash: string): boolean;
}
export const PASSWORD_HASHER = Symbol('PASSWORD_HASHER');

/** Is this password known from a breach corpus? ACC-011. */
export interface BreachedPasswordChecker {
  isBreached(password: string): boolean;
}
export const BREACHED_PASSWORD_CHECKER = Symbol('BREACHED_PASSWORD_CHECKER');

export interface EmailMessage {
  readonly to: string;
  /** Logged instead of the address, which is personal data. */
  readonly userId: string;
  /** A stable name for the kind of message, for logs and tests. */
  readonly template: string;
  readonly subject: string;
  /** The plain-text alternative. Every message has one. */
  readonly text: string;
  /** The same message as HTML for mail clients: inline styles, no remote content. */
  readonly html: string;
  /**
   * The same key for every attempt at one message: its outbox event's id. A
   * provider that deduplicates on it sends a redelivered event once (MSG-015).
   */
  readonly idempotencyKey: string;
}

/**
 * Sends an email. Called only from outbox handlers, after the transaction that
 * decided to send it has committed. Never logs the body: it carries links with
 * one-time tokens in them.
 */
export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}
export const EMAIL_SENDER = Symbol('EMAIL_SENDER');
