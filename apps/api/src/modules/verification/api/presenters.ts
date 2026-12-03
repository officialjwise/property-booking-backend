import {
  asIsoDateTime,
  type EvidenceView,
  type IsoDateTime,
  type Uuid,
  type VerificationCaseView,
} from '@officialjwise/property-booking-contracts';
import type { CaseRecord } from '../application/case.use-cases';
import type { VerificationEvidenceEntity } from '../infrastructure/verification.entities';

/*
 * Allowlist serialisers. The evidence presenter is the only place evidence
 * leaves the module as data, and it names every field: never the storage
 * key, the digest, or anything read from the file. INV-D7, TRU-014.
 */

const uuid = (value: string): Uuid => value as Uuid;
const instant = (value: Date | null): IsoDateTime | null => (value ? asIsoDateTime(value) : null);

export function presentCase(record: CaseRecord): VerificationCaseView {
  const { verificationCase: c } = record;
  return {
    id: uuid(c.id),
    organizationId: uuid(c.organizationId),
    subjectType: c.subjectType,
    subjectId: uuid(c.subjectId),
    status: c.status,
    level: c.level,
    openedAt: asIsoDateTime(c.openedAt),
    submittedAt: instant(c.submittedAt),
    decidedAt: instant(c.decidedAt),
    validFrom: instant(c.validFrom),
    validUntil: instant(c.validUntil),
    decisionReason: c.decisionReason,
    claim:
      record.isOfficer && c.claimedBy !== null && c.claimedUntil !== null
        ? { claimedBy: uuid(c.claimedBy), claimedUntil: asIsoDateTime(c.claimedUntil) }
        : null,
    prechecks:
      record.prechecks?.map((precheck) => ({
        check: precheck.checkName,
        outcome: precheck.outcome,
        detail: precheck.detail,
        ranAt: asIsoDateTime(precheck.ranAt),
      })) ?? null,
  };
}

export function presentEvidence(evidence: VerificationEvidenceEntity): EvidenceView {
  return {
    id: uuid(evidence.id),
    caseId: uuid(evidence.caseId),
    kind: evidence.kind,
    status: evidence.status,
    contentType: evidence.contentType,
    sizeBytes: evidence.sizeBytes,
    uploadedAt: asIsoDateTime(evidence.uploadedAt),
    scannedAt: instant(evidence.scannedAt),
    rejectionReason: evidence.rejectionReason,
  };
}
