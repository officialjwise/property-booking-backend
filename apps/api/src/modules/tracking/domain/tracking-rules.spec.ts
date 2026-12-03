import {
  SampleDiscardReason,
  TrackingSessionStatus,
  TrackingTerminationCause,
  ViewingStatus,
} from '@officialjwise/property-booking-contracts';
import {
  ETA_STATEMENT,
  consentExpiry,
  consentValidity,
  distanceMetres,
  etaRange,
  judgeSample,
  positionAge,
  taskIsLive,
  terminationCauseAt,
  type SessionSnapshot,
} from './tracking-rules';

const NOW = new Date('2026-12-01T10:00:00.000Z');
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

describe('consent (TRK-018, TRK-020)', () => {
  it('is valid only affirmed, unrevoked and unexpired', () => {
    expect(consentValidity(null, NOW)).toEqual({ valid: false, reason: 'not_affirmed' });
    expect(consentValidity({ affirmed: false, expiresAt: at(30), revokedAt: null }, NOW)).toEqual({
      valid: false,
      reason: 'not_affirmed',
    });
    expect(consentValidity({ affirmed: true, expiresAt: at(30), revokedAt: at(-1) }, NOW)).toEqual({
      valid: false,
      reason: 'revoked',
    });
    expect(consentValidity({ affirmed: true, expiresAt: NOW, revokedAt: null }, NOW)).toEqual({
      valid: false,
      reason: 'expired',
    });
    expect(consentValidity({ affirmed: true, expiresAt: at(1), revokedAt: null }, NOW)).toEqual({
      valid: true,
    });
  });

  it('ends at the earliest of what was asked, the maximum, and the viewing’s end plus grace', () => {
    const base = { now: NOW, maximumMinutes: 180, graceMinutes: 15 };
    expect(consentExpiry({ ...base, requestedMinutes: 30, viewingEndsAt: at(120) })).toEqual(
      at(30),
    );
    expect(consentExpiry({ ...base, requestedMinutes: 600, viewingEndsAt: at(600) })).toEqual(
      at(180),
    );
    expect(consentExpiry({ ...base, requestedMinutes: 180, viewingEndsAt: at(60) })).toEqual(
      at(75),
    );
    expect(consentExpiry({ ...base, requestedMinutes: 60, viewingEndsAt: at(-15) })).toBeNull();
  });
});

describe('the task a session serves (TRK-016)', () => {
  const viewing = { status: ViewingStatus.Confirmed, startsAt: at(60), endsAt: at(120) };
  it('is live from shortly before the viewing until it ends, and only once agreed', () => {
    expect(taskIsLive(viewing, NOW, 120)).toBe(true);
    expect(taskIsLive(viewing, NOW, 30)).toBe(false);
    expect(taskIsLive(viewing, at(120), 120)).toBe(false);
    expect(taskIsLive({ ...viewing, status: ViewingStatus.Proposed }, NOW, 120)).toBe(false);
    expect(taskIsLive({ ...viewing, status: ViewingStatus.InProgress }, at(90), 120)).toBe(true);
  });
});

describe('termination (TRK-022): seven causes, decided in one order on every node', () => {
  const live: SessionSnapshot = {
    status: TrackingSessionStatus.Active,
    expiresAt: at(60),
    sharerUserId: 'agent',
    consent: { affirmed: true, expiresAt: at(60), revokedAt: null },
    viewing: { status: ViewingStatus.AgentEnRoute, assigneeUserId: 'agent', endsAt: at(90) },
    suspendedAccount: false,
    organizationActive: true,
  };

  it('lets a live session go on', () => {
    expect(terminationCauseAt(live, NOW)).toBeNull();
  });

  it.each<[TrackingTerminationCause, Partial<SessionSnapshot>]>([
    [
      TrackingTerminationCause.ConsentRevoked,
      { consent: { affirmed: true, expiresAt: at(60), revokedAt: NOW } },
    ],
    [TrackingTerminationCause.OrganizationSuspended, { organizationActive: false }],
    [TrackingTerminationCause.AccountSuspended, { suspendedAccount: true }],
    [
      TrackingTerminationCause.TaskCancelled,
      { viewing: { status: ViewingStatus.Cancelled, assigneeUserId: 'agent', endsAt: at(90) } },
    ],
    [
      TrackingTerminationCause.TaskCancelled,
      { viewing: { status: ViewingStatus.Requested, assigneeUserId: 'agent', endsAt: at(90) } },
    ],
    [
      TrackingTerminationCause.TaskCompleted,
      { viewing: { status: ViewingStatus.Completed, assigneeUserId: 'agent', endsAt: at(90) } },
    ],
    [
      TrackingTerminationCause.TaskCompleted,
      { viewing: { status: ViewingStatus.NoShow, assigneeUserId: 'agent', endsAt: at(90) } },
    ],
    [
      TrackingTerminationCause.Reassigned,
      { viewing: { status: ViewingStatus.Confirmed, assigneeUserId: 'colleague', endsAt: at(90) } },
    ],
    [TrackingTerminationCause.Expired, { expiresAt: NOW }],
    [
      TrackingTerminationCause.Expired,
      { consent: { affirmed: true, expiresAt: NOW, revokedAt: null } },
    ],
  ])('ends by %s', (cause, change) => {
    expect(terminationCauseAt({ ...live, ...change }, NOW)).toBe(cause);
  });

  it('names the same cause whichever applies first, in a fixed order', () => {
    expect(
      terminationCauseAt(
        {
          ...live,
          consent: { affirmed: true, expiresAt: NOW, revokedAt: NOW },
          organizationActive: false,
          suspendedAccount: true,
        },
        NOW,
      ),
    ).toBe(TrackingTerminationCause.ConsentRevoked);
  });

  it('never ends a session that has already ended', () => {
    for (const status of [TrackingSessionStatus.Terminated, TrackingSessionStatus.Declined]) {
      expect(terminationCauseAt({ ...live, status, organizationActive: false }, NOW)).toBeNull();
    }
  });
});

describe('samples (TRK-031, TRK-032, INV-C8)', () => {
  const thresholds = { minimumAccuracyMetres: 150, staleAfterSeconds: 120 };
  const fresh = { lastSequence: 4, lastRecordedAt: at(-1) };
  const sample = (
    overrides: Partial<{ accuracyMetres: number; recordedAt: Date; sequence: number }> = {},
  ) => ({
    accuracyMetres: 20,
    recordedAt: NOW,
    sequence: 5,
    ...overrides,
  });

  it('records a good reading', () => {
    expect(judgeSample(sample(), fresh, NOW, thresholds)).toEqual({ kind: 'record' });
  });

  it('refuses a reading too inaccurate to show, or dated in the future beyond clock skew', () => {
    expect(judgeSample(sample({ accuracyMetres: 151 }), fresh, NOW, thresholds)).toEqual({
      kind: 'refuse',
      rule: 'accuracy_threshold',
    });
    expect(
      judgeSample(sample({ recordedAt: new Date(NOW.getTime() + 31_000) }), fresh, NOW, thresholds),
    ).toEqual({
      kind: 'refuse',
      rule: 'recorded_in_future',
    });
    expect(
      judgeSample(sample({ recordedAt: new Date(NOW.getTime() + 20_000) }), fresh, NOW, thresholds)
        .kind,
    ).toBe('record');
  });

  it('discards a replayed, an out-of-order and a stale reading', () => {
    expect(judgeSample(sample({ sequence: 4 }), fresh, NOW, thresholds)).toEqual({
      kind: 'discard',
      reason: SampleDiscardReason.Replayed,
    });
    expect(judgeSample(sample({ recordedAt: at(-2) }), fresh, NOW, thresholds)).toEqual({
      kind: 'discard',
      reason: SampleDiscardReason.OutOfOrder,
    });
    expect(
      judgeSample(
        sample({ recordedAt: new Date(NOW.getTime() - 121_000) }),
        { lastSequence: 0, lastRecordedAt: null },
        NOW,
        thresholds,
      ),
    ).toEqual({ kind: 'discard', reason: SampleDiscardReason.TooOld });
  });

  it('gives every position its age and marks it stale past the threshold', () => {
    expect(positionAge(new Date(NOW.getTime() - 120_000), NOW, 120)).toEqual({
      ageSeconds: 120,
      stale: false,
    });
    expect(positionAge(new Date(NOW.getTime() - 121_000), NOW, 120)).toEqual({
      ageSeconds: 121,
      stale: true,
    });
    expect(positionAge(new Date(NOW.getTime() + 5_000), NOW, 120)).toEqual({
      ageSeconds: 0,
      stale: false,
    });
  });
});

describe('arrival estimates (TRK-033)', () => {
  it('measures straight-line distance', () => {
    // Accra to Kumasi is about 200 km as the crow flies.
    const km =
      distanceMetres(
        { latitude: 5.6037, longitude: -0.187 },
        { latitude: 6.6885, longitude: -1.6244 },
      ) / 1000;
    expect(km).toBeGreaterThan(190);
    expect(km).toBeLessThan(205);
  });

  it('is a range with its uncertainty stated, never a single time', () => {
    for (const metres of [0, 800, 5_000, 25_000]) {
      const eta = etaRange(metres);
      expect(eta.latestMinutes).toBeGreaterThan(eta.earliestMinutes);
      expect(eta.statement).toBe(ETA_STATEMENT);
    }
    expect(etaRange(25_000).earliestMinutes).toBeGreaterThan(etaRange(5_000).earliestMinutes);
    expect(ETA_STATEMENT).toMatch(/not a promise/);
  });
});
