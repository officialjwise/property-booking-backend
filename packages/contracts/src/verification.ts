import type { IsoDateTime, Uuid } from './common/branded';
import type { VerificationStatus, VerificationSubjectType } from './enums';

/**
 * Verification contracts. TRU-001 to TRU-021.
 *
 * Evidence is the most sensitive data the platform holds before payments
 * exist. Nothing here ever carries a document, a storage location, or a field
 * read from a document: an applicant sees what they uploaded and its scan
 * status; an officer reaches a file only through a short-lived link whose
 * issuance is logged. Every path below is relative to `/api/v1`.
 */

/** What a piece of evidence is, as the uploader declares it. */
export const EvidenceKind = {
  IdentityDocument: 'identity_document',
  RegistrationCertificate: 'registration_certificate',
  LicenceCertificate: 'licence_certificate',
  TitleDocument: 'title_document',
  AuthorityLetter: 'authority_letter',
  BankStatement: 'bank_statement',
  Other: 'other',
} as const;
export type EvidenceKind = (typeof EvidenceKind)[keyof typeof EvidenceKind];

/**
 * `quarantined` until the virus scan passes (TRU-011); only `clean` evidence
 * can be opened, by an officer. `deleted` once its retention ends (TRU-013).
 */
export const EvidenceStatus = {
  Quarantined: 'quarantined',
  Clean: 'clean',
  Rejected: 'rejected',
  Deleted: 'deleted',
} as const;
export type EvidenceStatus = (typeof EvidenceStatus)[keyof typeof EvidenceStatus];

/** What an officer decided. Only a person decides (TRU-007). */
export const VerificationOutcome = {
  Approved: 'approved',
  Rejected: 'rejected',
  MoreInformationRequested: 'more_information_requested',
} as const;
export type VerificationOutcome = (typeof VerificationOutcome)[keyof typeof VerificationOutcome];

/** How strongly an approval was established. */
export const VerificationLevel = {
  /** An officer examined the documents. */
  DocumentsExamined: 'documents_examined',
  /** An officer also confirmed it with the issuing authority. */
  ConfirmedWithIssuer: 'confirmed_with_issuer',
} as const;
export type VerificationLevel = (typeof VerificationLevel)[keyof typeof VerificationLevel];

/**
 * An automated pre-check's finding, advisory only (TRU-008). `unavailable`
 * means the check could not be completed and proves nothing either way
 * (TRU-020).
 */
export const PrecheckOutcome = {
  Consistent: 'consistent',
  Inconsistent: 'inconsistent',
  NotFound: 'not_found',
  Unavailable: 'unavailable',
} as const;
export type PrecheckOutcome = (typeof PrecheckOutcome)[keyof typeof PrecheckOutcome];

/**
 * `POST /verification-cases`. An administrator opens a case for something
 * their organization answers for: the organization itself
 * (`organization_legal`, `payout_beneficiary`), an agent's licence
 * (`agency_licence`, subject: the agent profile's user id), a member's
 * identity (`individual_identity`, subject: the member's user id), or a
 * property it owns (`property_authority`). Two open cases of one type for one
 * subject are refused with `VERIFICATION_CASE_OPEN` (TRU-006).
 */
export interface OpenVerificationCaseRequest {
  readonly organizationId: Uuid;
  readonly subjectType: VerificationSubjectType;
  readonly subjectId: Uuid;
}

export interface VerificationCaseView {
  readonly id: Uuid;
  readonly organizationId: Uuid;
  readonly subjectType: VerificationSubjectType;
  readonly subjectId: Uuid;
  readonly status: VerificationStatus;
  readonly level: VerificationLevel | null;
  readonly openedAt: IsoDateTime;
  readonly submittedAt: IsoDateTime | null;
  readonly decidedAt: IsoDateTime | null;
  /** Set on approval; the approval lapses at `validUntil` (TRU-004). */
  readonly validFrom: IsoDateTime | null;
  readonly validUntil: IsoDateTime | null;
  /** The officer's stated reason for the latest decision, shown to the applicant. */
  readonly decisionReason: string | null;
  /** Who is working it and until when. Shown to verification officers only; null for applicants. */
  readonly claim: QueueClaimView | null;
  /** Advisory automated pre-checks (TRU-008). Verification officers only; null for applicants. */
  readonly prechecks: readonly PrecheckView[] | null;
}

/** A piece of evidence, without its content or where it is kept. */
export interface EvidenceView {
  readonly id: Uuid;
  readonly caseId: Uuid;
  readonly kind: EvidenceKind;
  readonly status: EvidenceStatus;
  /** Detected from the content itself, never from the name or the declared type. */
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly uploadedAt: IsoDateTime;
  readonly scannedAt: IsoDateTime | null;
  /** Why it was refused, for `rejected`. */
  readonly rejectionReason: string | null;
}

/**
 * `POST /verification-evidence/{id}/access-grants`. A link to the file, for
 * the officer holding the case, valid for two minutes. Its issuance is
 * logged with officer, case, file and time (TRU-010).
 */
export interface EvidenceAccessGrantView {
  readonly url: string;
  readonly expiresAt: IsoDateTime;
}

/** Who holds a queue item, and until when. ADM-007 to ADM-009. */
export interface QueueClaimView {
  readonly claimedBy: Uuid;
  readonly claimedUntil: IsoDateTime;
}

/** `POST /verification-cases/{id}/decisions`. Officers holding the case only. */
export interface VerificationDecisionRequest {
  readonly outcome: VerificationOutcome;
  /** Shown to the applicant. 3 to 500 characters. */
  readonly reason: string;
  /** Required to approve. */
  readonly level?: VerificationLevel;
  /**
   * Required to approve: when the approval lapses. For a licence, no later
   * than the licence's own expiry.
   */
  readonly validUntil?: IsoDateTime;
}

/** An automated pre-check on a case, advisory only. Officers only. */
export interface PrecheckView {
  readonly check: string;
  readonly outcome: PrecheckOutcome;
  readonly detail: string;
  readonly ranAt: IsoDateTime;
}

/**
 * The summary of a verification that other parts of the platform see:
 * level, status, validity and a reference, and nothing else (TRU-015).
 */
export interface VerificationSummary {
  readonly subjectType: VerificationSubjectType;
  readonly level: VerificationLevel | null;
  readonly status: VerificationStatus;
  readonly validFrom: IsoDateTime | null;
  readonly validUntil: IsoDateTime | null;
  /** The case, for staff to look up. */
  readonly reference: Uuid;
}
