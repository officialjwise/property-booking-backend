import { FixedClock, SystemClock } from './clock';

describe('FixedClock', () => {
  it('does not move on its own', () => {
    const clock = new FixedClock('2026-01-01T00:00:00.000Z');
    const first = clock.nowMs();

    for (let index = 0; index < 1_000; index += 1) {
      // busy work
    }

    expect(clock.nowMs()).toBe(first);
  });

  it('advances only when told to', () => {
    const clock = new FixedClock('2026-01-01T00:00:00.000Z');

    clock.advanceMinutes(15);
    expect(clock.now().toISOString()).toBe('2026-01-01T00:15:00.000Z');

    clock.advanceHours(1);
    expect(clock.now().toISOString()).toBe('2026-01-01T01:15:00.000Z');

    clock.advanceDays(1);
    expect(clock.now().toISOString()).toBe('2026-01-02T01:15:00.000Z');
  });

  it('can be set to an exact instant', () => {
    const clock = new FixedClock();
    clock.set('2027-06-15T12:00:00.000Z');

    expect(clock.now().toISOString()).toBe('2027-06-15T12:00:00.000Z');
  });

  it('hands out copies, so a caller cannot mutate the clock', () => {
    const clock = new FixedClock('2026-01-01T00:00:00.000Z');
    const handed = clock.now();

    handed.setFullYear(1999);

    expect(clock.now().toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });
});

describe('SystemClock', () => {
  it('reports the real time', () => {
    const clock = new SystemClock();
    const before = Date.now();
    const observed = clock.nowMs();

    expect(observed).toBeGreaterThanOrEqual(before);
    expect(observed).toBeLessThan(before + 1_000);
  });
});
