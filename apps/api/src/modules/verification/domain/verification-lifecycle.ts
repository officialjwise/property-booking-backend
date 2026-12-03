import { VerificationStatus } from '@officialjwise/property-booking-contracts';

/**
 * The verification case lifecycle (TRU-003). Every transition is named and
 * lists the states it may start from; anything else is refused, and each one
 * taken is recorded with its actor and reason.
 *
 *   draft ──submit──▶ submitted ──claim──▶ in_review ──approve──▶ approved ──expire──▶ expired
 *     ▲                                       │  ├──reject──▶ rejected
 *     └──submit── more_information_requested ◀┘──request_information
 *
 * `expire` also ends an approval early, when what it approved has changed
 * (a licence's details): an approval is of particular facts, not of a name.
 */
export const VerificationTransition = {
  Submit: 'submit',
  Claim: 'claim',
  Approve: 'approve',
  Reject: 'reject',
  RequestInformation: 'request_information',
  Expire: 'expire',
} as const;
export type VerificationTransition =
  (typeof VerificationTransition)[keyof typeof VerificationTransition];

const V = VerificationStatus;

export const VERIFICATION_TRANSITIONS: Readonly<
  Record<
    VerificationTransition,
    { readonly from: readonly VerificationStatus[]; readonly to: VerificationStatus }
  >
> = {
  submit: { from: [V.Draft, V.MoreInformationRequested], to: V.Submitted },
  claim: { from: [V.Submitted, V.InReview], to: V.InReview },
  approve: { from: [V.InReview], to: V.Approved },
  reject: { from: [V.InReview], to: V.Rejected },
  request_information: { from: [V.InReview], to: V.MoreInformationRequested },
  expire: { from: [V.Approved], to: V.Expired },
};

export function nextVerificationStatus(
  status: VerificationStatus,
  transition: VerificationTransition,
): VerificationStatus | null {
  const rule = VERIFICATION_TRANSITIONS[transition];
  return rule.from.includes(status) ? rule.to : null;
}

/** Open: still being prepared or worked. TRU-006 allows one per subject and type. */
export const OPEN_STATUSES: readonly VerificationStatus[] = [
  V.Draft,
  V.Submitted,
  V.InReview,
  V.MoreInformationRequested,
];

/** Where the applicant may still add evidence. */
export function acceptsEvidence(status: VerificationStatus): boolean {
  return status === V.Draft || status === V.MoreInformationRequested;
}

/**
 * TRU-004, TRU-020: whether an approval covers `at`. Only an approval, and
 * only inside its validity: a case that could not be completed, lapsed or
 * was refused never reads as verified.
 */
export function isCurrentApproval(
  approval: {
    readonly status: VerificationStatus;
    readonly validFrom: Date | null;
    readonly validUntil: Date | null;
  },
  at: Date,
): boolean {
  return (
    approval.status === V.Approved &&
    approval.validFrom !== null &&
    approval.validUntil !== null &&
    approval.validFrom.getTime() <= at.getTime() &&
    at.getTime() < approval.validUntil.getTime()
  );
}
