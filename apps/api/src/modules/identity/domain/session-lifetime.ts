/**
 * When a session stops being usable. ACC-024.
 *
 * Two clocks, after the OWASP session management guidance: an absolute
 * lifetime that rotation never extends, and an idle timeout that lapses when
 * a session is not refreshed for long enough. A stolen refresh token cannot
 * be kept alive forever by using it, and one left on a forgotten device dies
 * on its own.
 */
export interface SessionTimes {
  readonly status: 'active' | 'revoked';
  readonly createdAt: Date;
  readonly lastRefreshedAt: Date | null;
  readonly expiresAt: Date;
}

export function lastActivity(session: SessionTimes): Date {
  return session.lastRefreshedAt ?? session.createdAt;
}

export function idleDeadline(session: SessionTimes, idleTimeoutSeconds: number): Date {
  return new Date(lastActivity(session).getTime() + idleTimeoutSeconds * 1_000);
}

export function isSessionLive(
  session: SessionTimes,
  now: Date,
  idleTimeoutSeconds: number,
): boolean {
  return (
    session.status === 'active' &&
    now.getTime() < session.expiresAt.getTime() &&
    now.getTime() < idleDeadline(session, idleTimeoutSeconds).getTime()
  );
}
