import { onClock, periodOf, resolveSlot, slotsOverlap, type Slot } from './viewing-slot';

function slot(localStart: string, timeZone: string, minutes: number): Slot {
  const resolved = resolveSlot(localStart, timeZone, minutes);
  if ('problem' in resolved) {
    throw new Error(`unexpected ${resolved.problem}`);
  }
  return resolved;
}

/**
 * TRK-005: a viewing's time is a wall-clock time on the property's clock,
 * and overlap is judged on real elapsed time, never on wall-clock arithmetic
 * that a daylight-saving change would break.
 */
describe('viewing slots on the property’s clock (TRK-005)', () => {
  it('reads a wall-clock time in the property’s zone, not the server’s', () => {
    const accra = slot('2026-06-02T10:00', 'Africa/Accra', 60);
    expect(accra.startsAt.toISOString()).toBe('2026-06-02T10:00:00.000Z');
    expect(accra.endsAt.toISOString()).toBe('2026-06-02T11:00:00.000Z');
    const lagos = slot('2026-06-02T10:00', 'Africa/Lagos', 60);
    expect(lagos.startsAt.toISOString()).toBe('2026-06-02T09:00:00.000Z');
  });

  it('refuses a time the clock skips, and one it shows twice', () => {
    expect(resolveSlot('2026-03-29T01:30', 'Europe/London', 60)).toEqual({
      problem: 'time_does_not_exist',
    });
    expect(resolveSlot('2026-10-25T01:30', 'Europe/London', 60)).toEqual({
      problem: 'time_is_ambiguous',
    });
  });

  it('judges overlap on elapsed time across the spring change', () => {
    // 00:30 GMT for two hours ends at 02:30 UTC, which the clock shows as 03:30 BST.
    const early = slot('2026-03-29T00:30', 'Europe/London', 120);
    expect(onClock(early, 'Europe/London')).toEqual({
      localStart: '2026-03-29T00:30',
      localEnd: '2026-03-29T03:30',
    });
    // Wall-clock sums say 00:30 + 2h = 02:30, before 03:00; in fact they overlap by half an hour.
    const next = slot('2026-03-29T03:00', 'Europe/London', 60);
    expect(slotsOverlap(early, next)).toBe(true);
  });

  it('judges overlap on elapsed time across the autumn change', () => {
    // 00:30 BST for two hours ends at 01:30 UTC, which the clock shows as 01:30 GMT.
    const late = slot('2026-10-25T00:30', 'Europe/London', 120);
    expect(onClock(late, 'Europe/London').localEnd).toBe('2026-10-25T01:30');
    // Wall-clock sums say 00:30 + 2h = 02:30, after 02:00; in fact they do not overlap.
    const next = slot('2026-10-25T02:00', 'Europe/London', 60);
    expect(slotsOverlap(late, next)).toBe(false);
  });

  it('treats back-to-back slots as free, as the database range does', () => {
    const first = slot('2026-06-02T10:00', 'Africa/Accra', 60);
    const second = slot('2026-06-02T11:00', 'Africa/Accra', 60);
    expect(slotsOverlap(first, second)).toBe(false);
    expect(periodOf(first)).toBe('[2026-06-02T10:00:00.000Z,2026-06-02T11:00:00.000Z)');
  });

  it('says what is wrong with a time it cannot use', () => {
    expect(resolveSlot('tomorrow', 'Africa/Accra', 60)).toEqual({ problem: 'not_a_local_time' });
    expect(resolveSlot('2026-02-30T10:00', 'Africa/Accra', 60)).toEqual({
      problem: 'not_a_local_time',
    });
    expect(resolveSlot('2026-06-02T10:00', 'Mars/Olympus', 60)).toEqual({
      problem: 'unknown_time_zone',
    });
    expect(resolveSlot('2026-06-02T10:00', 'Africa/Accra', 10)).toEqual({
      problem: 'duration_out_of_range',
    });
    expect(resolveSlot('2026-06-02T10:00', 'Africa/Accra', 241)).toEqual({
      problem: 'duration_out_of_range',
    });
  });
});
