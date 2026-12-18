import { ModerationSeverity, ReportReason } from '@officialjwise/property-booking-contracts';

/** TRU-027: the severity a reason carries. */
export const SEVERITY_OF: Readonly<Record<ReportReason, ModerationSeverity>> = {
  [ReportReason.Fraud]: ModerationSeverity.Critical,
  [ReportReason.IllegalContent]: ModerationSeverity.Critical,
  [ReportReason.PersonalData]: ModerationSeverity.High,
  [ReportReason.Misleading]: ModerationSeverity.Medium,
  [ReportReason.Offensive]: ModerationSeverity.Medium,
  [ReportReason.Spam]: ModerationSeverity.Low,
  [ReportReason.Other]: ModerationSeverity.Low,
};

const RANK: Readonly<Record<ModerationSeverity, number>> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

/**
 * ADM-019, ADM-022: the category a take-down of a reported item is told
 * under. The first of the flag's most severe reasons, the one its severity
 * comes from.
 */
export function worstReason(reasons: readonly ReportReason[]): ReportReason {
  return reasons.reduce<ReportReason>(
    (worst, next) => (RANK[SEVERITY_OF[next]] > RANK[SEVERITY_OF[worst]] ? next : worst),
    reasons[0] ?? ReportReason.Other,
  );
}

/** The most severe of a flag's reasons: a flag is as serious as its worst report. */
export function severityOf(reasons: readonly ReportReason[]): ModerationSeverity {
  return reasons
    .map((reason) => SEVERITY_OF[reason])
    .reduce((worst, next) => (RANK[next] > RANK[worst] ? next : worst), ModerationSeverity.Low);
}

const CENTURY_MS = 100 * 365.25 * 86_400_000;

/**
 * ADM-006, TRU-027: the queue's order in one sortable instant. Most severe
 * first, then oldest first within a severity: the first report's time,
 * pushed back a century per step of severity, so ascending order is the
 * order to work in.
 */
export function queueKey(firstReportedAt: Date, severity: ModerationSeverity): Date {
  return new Date(firstReportedAt.getTime() - RANK[severity] * CENTURY_MS);
}
