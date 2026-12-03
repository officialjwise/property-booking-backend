import {
  asIsoDateTime,
  type AppealView,
  type IsoDateTime,
  type ModerationDecisionView,
  type ModerationFlagDetailView,
  type ModerationFlagView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import type { DecisionRecord } from '../application/appeal.use-cases';
import type { FlagRecord } from '../application/queue.use-cases';
import type { ModerationAppealEntity } from '../infrastructure/moderation.entities';

/*
 * Allowlist serialisers. Who reported something never leaves this module:
 * no view below names a reporter, and the moderator who decided is named to
 * nobody but the audit trail.
 */

const uuid = (value: string): Uuid => value as Uuid;
const instant = (value: Date | null): IsoDateTime | null => (value ? asIsoDateTime(value) : null);

export function presentFlag({ flag }: FlagRecord): ModerationFlagView {
  return {
    id: uuid(flag.id),
    contentType: flag.contentType,
    contentId: uuid(flag.contentId),
    organizationId: uuid(flag.organizationId),
    severity: flag.severity,
    reasons: [...flag.reasons],
    status: flag.status,
    reportCount: flag.reportCount,
    firstReportedAt: asIsoDateTime(flag.firstReportedAt),
    lastReportedAt: asIsoDateTime(flag.lastReportedAt),
    claim:
      flag.claimedBy !== null && flag.claimedUntil !== null
        ? { claimedBy: uuid(flag.claimedBy), claimedUntil: asIsoDateTime(flag.claimedUntil) }
        : null,
  };
}

export function presentFlagDetail(record: FlagRecord): ModerationFlagDetailView {
  return {
    ...presentFlag(record),
    reports: (record.reports ?? []).map((report) => ({
      reason: report.reason,
      details: report.details,
      reportedAt: asIsoDateTime(report.reportedAt),
    })),
  };
}

export function presentAppeal(appeal: ModerationAppealEntity): AppealView {
  return {
    id: uuid(appeal.id),
    decisionId: uuid(appeal.decisionId),
    status: appeal.status,
    statement: appeal.statement,
    createdAt: asIsoDateTime(appeal.createdAt),
    decidedAt: instant(appeal.decidedAt),
    decisionReason: appeal.decisionReason,
  };
}

export function presentDecision({ decision, appeal }: DecisionRecord): ModerationDecisionView {
  return {
    id: uuid(decision.id),
    organizationId: uuid(decision.organizationId),
    contentType: decision.contentType,
    contentId: uuid(decision.contentId),
    action: decision.action,
    reason: decision.reason,
    decidedAt: asIsoDateTime(decision.decidedAt),
    appeal: appeal ? presentAppeal(appeal) : null,
  };
}
