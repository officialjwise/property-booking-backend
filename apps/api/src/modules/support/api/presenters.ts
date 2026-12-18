import {
  asIsoDateTime,
  asUuid,
  type SupportCaseEntryView,
  type SupportCaseView,
} from '@officialjwise/property-booking-contracts';
import type { SupportCaseEntryRecord, SupportCaseRecord } from '../application/support-cases';

/**
 * Response builders, each field chosen by name. The requester never sees who
 * on staff has a case or wrote an entry.
 */
export function presentSupportCase({ supportCase, staffView }: SupportCaseRecord): SupportCaseView {
  return {
    id: asUuid(supportCase.id),
    requesterId: asUuid(supportCase.requesterId),
    category: supportCase.category,
    subject: { type: supportCase.subjectType, id: asUuid(supportCase.subjectId) },
    title: supportCase.title,
    state: supportCase.state,
    assigneeId: staffView && supportCase.assigneeId ? asUuid(supportCase.assigneeId) : null,
    createdAt: asIsoDateTime(supportCase.createdAt),
    lastActivityAt: asIsoDateTime(supportCase.lastActivityAt),
    resolvedAt: supportCase.resolvedAt ? asIsoDateTime(supportCase.resolvedAt) : null,
  };
}

/** Staff see every detail; the requester only the state a change moved the case to. */
function visibleDetails(
  details: Readonly<Record<string, string>>,
  staffView: boolean,
): Record<string, string> {
  if (staffView) {
    return { ...details };
  }
  const state = details['state'];
  return state === undefined ? {} : { state };
}

export function presentSupportCaseEntry({
  entry,
  staffView,
}: SupportCaseEntryRecord): SupportCaseEntryView {
  return {
    id: asUuid(entry.id),
    kind: entry.kind,
    fromStaff: entry.fromStaff,
    authorId: staffView || !entry.fromStaff ? asUuid(entry.authorId) : null,
    body: entry.body,
    event: entry.event,
    details: visibleDetails(entry.details, staffView),
    createdAt: asIsoDateTime(entry.createdAt),
  };
}
