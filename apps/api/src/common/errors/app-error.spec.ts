import { ErrorCode } from '@officialjwise/property-booking-contracts';
import { AppError, conflict, featureDisabled, forbidden, notFound } from './app-error';

describe('AppError', () => {
  it('maps every code to an HTTP status', () => {
    // The status table is typed as Record<ErrorCode, number>, so a new code
    // without a status will not compile. This asserts the runtime side too.
    for (const code of Object.values(ErrorCode)) {
      const error = new AppError(code);
      expect(error.httpStatus).toBeGreaterThanOrEqual(400);
      expect(error.httpStatus).toBeLessThan(600);
    }
  });

  it('puts client mistakes in the 4xx range and ours in 5xx', () => {
    expect(new AppError(ErrorCode.NOT_FOUND).httpStatus).toBe(404);
    expect(new AppError(ErrorCode.FORBIDDEN).httpStatus).toBe(403);
    expect(new AppError(ErrorCode.VALIDATION_FAILED).httpStatus).toBe(422);
    expect(new AppError(ErrorCode.UNIT_UNAVAILABLE).httpStatus).toBe(409);
    expect(new AppError(ErrorCode.INTERNAL_ERROR).httpStatus).toBe(500);
    expect(new AppError(ErrorCode.LEDGER_IMBALANCE).httpStatus).toBe(500);
  });

  it('gives a uniform message for a failed login, revealing nothing', () => {
    // ACC-014: unknown identifier, wrong password and unverified account must
    // be indistinguishable to the caller.
    const message = new AppError(ErrorCode.INVALID_CREDENTIALS).message;

    expect(message).toBe('Those credentials are not valid.');
    expect(message).not.toMatch(/password|email|exists|unverified|account/i);
  });

  it('never leaks the internal context into the message', () => {
    const error = new AppError(ErrorCode.FORBIDDEN, undefined, {
      context: { userId: 'user-1', reason: 'not a member of org-9' },
    });

    expect(error.message).not.toContain('org-9');
    expect(error.context).toEqual({ userId: 'user-1', reason: 'not a member of org-9' });
  });

  it('carries every unmet publish-gate condition, not just the first', () => {
    const error = new AppError(ErrorCode.PUBLISH_GATE_FAILED, undefined, {
      unmetConditions: ['organization_unverified', 'mandate_missing', 'no_approved_media'],
    });

    expect(error.unmetConditions).toHaveLength(3);
  });

  it('keeps the cause for logging without exposing it', () => {
    const cause = new Error('connection refused');
    const error = new AppError(ErrorCode.SERVICE_UNAVAILABLE, undefined, { cause });

    expect(error.cause).toBe(cause);
    expect(error.message).not.toContain('connection refused');
  });

  it('recognises its own instances', () => {
    expect(AppError.isAppError(new AppError(ErrorCode.NOT_FOUND))).toBe(true);
    expect(AppError.isAppError(new Error('plain'))).toBe(false);
    expect(AppError.isAppError(null)).toBe(false);
  });

  describe('constructors', () => {
    it('builds the common cases', () => {
      expect(notFound('Listing').message).toBe('Listing does not exist.');
      expect(forbidden().code).toBe(ErrorCode.FORBIDDEN);
      expect(conflict('Already published.').httpStatus).toBe(409);

      const disabled = featureDisabled('liveTracking');
      expect(disabled.code).toBe(ErrorCode.FEATURE_DISABLED);
      // The flag name is context, not a message the caller reads.
      expect(disabled.message).not.toContain('liveTracking');
      expect(disabled.context).toEqual({ flag: 'liveTracking' });
    });
  });
});
