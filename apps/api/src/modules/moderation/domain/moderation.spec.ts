import { ModerationSeverity, ReportReason } from '@officialjwise/property-booking-contracts';
import { SEVERITY_OF, queueKey, severityOf, worstReason } from './moderation';

/** TRU-027, ADM-006: severity and the queue's order, as pure functions. */
describe('moderation severity and queue order (TRU-027, ADM-006)', () => {
  it('gives every reason a severity', () => {
    for (const reason of Object.values(ReportReason)) {
      expect(Object.values(ModerationSeverity)).toContain(SEVERITY_OF[reason]);
    }
  });

  it('takes the most severe of a flag’s reasons', () => {
    expect(severityOf([ReportReason.Spam])).toBe(ModerationSeverity.Low);
    expect(severityOf([ReportReason.Spam, ReportReason.Misleading])).toBe(
      ModerationSeverity.Medium,
    );
    expect(severityOf([ReportReason.Misleading, ReportReason.PersonalData])).toBe(
      ModerationSeverity.High,
    );
    expect(severityOf([ReportReason.Other, ReportReason.Fraud, ReportReason.Spam])).toBe(
      ModerationSeverity.Critical,
    );
  });

  it('orders the queue most severe first, then oldest first within a severity', () => {
    const base = new Date('2026-12-01T09:00:00.000Z').getTime();
    const at = (minutes: number) => new Date(base + minutes * 60_000);
    const flags = [
      { name: 'low, oldest', key: queueKey(at(0), ModerationSeverity.Low) },
      { name: 'critical, newest', key: queueKey(at(600), ModerationSeverity.Critical) },
      { name: 'high', key: queueKey(at(5), ModerationSeverity.High) },
      { name: 'critical, older', key: queueKey(at(10), ModerationSeverity.Critical) },
      { name: 'medium', key: queueKey(at(1), ModerationSeverity.Medium) },
    ];

    const order = [...flags]
      .sort((a, b) => a.key.getTime() - b.key.getTime())
      .map((flag) => flag.name);

    expect(order).toEqual(['critical, older', 'critical, newest', 'high', 'medium', 'low, oldest']);
  });

  it('keeps severity ahead of age even for a flag years older', () => {
    const recentCritical = queueKey(
      new Date('2030-01-01T00:00:00.000Z'),
      ModerationSeverity.Critical,
    );
    const ancientLow = queueKey(new Date('2001-01-01T00:00:00.000Z'), ModerationSeverity.Low);
    expect(recentCritical.getTime()).toBeLessThan(ancientLow.getTime());
  });
});

describe('worstReason (ADM-019, ADM-022)', () => {
  it('is the first of the most severe reasons, the one the severity comes from', () => {
    expect(worstReason([ReportReason.Spam])).toBe(ReportReason.Spam);
    expect(worstReason([ReportReason.Spam, ReportReason.Misleading, ReportReason.Offensive])).toBe(
      ReportReason.Misleading,
    );
    expect(worstReason([ReportReason.Spam, ReportReason.IllegalContent, ReportReason.Fraud])).toBe(
      ReportReason.IllegalContent,
    );
    expect(worstReason([])).toBe(ReportReason.Other);
  });
});
