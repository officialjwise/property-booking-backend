import { OrganizationStatus } from '@officialjwise/property-booking-contracts';

/**
 * The organization lifecycle (ORG-003). Each transition names the states it
 * may start from; anything else is refused. Verification drives the first
 * three, platform staff the rest.
 *
 *   draft ──submit──▶ pending_verification ──activate──▶ active ◀──reinstate── suspended
 *     ▲                       │                            │                       ▲
 *     └─────return_to_draft───┘                            └────────suspend────────┘
 *   any state but closed ──close──▶ closed
 *
 * Activation is accepted from `draft` too. The events that drive it are
 * delivered at least once and in order only when nothing fails: if the
 * approval of a legal verification is handled before its submission, the
 * organization must still become active rather than wait forever.
 */
export const OrganizationTransition = {
  SubmitForVerification: 'submit_for_verification',
  Activate: 'activate',
  ReturnToDraft: 'return_to_draft',
  Suspend: 'suspend',
  Reinstate: 'reinstate',
  Close: 'close',
} as const;
export type OrganizationTransition =
  (typeof OrganizationTransition)[keyof typeof OrganizationTransition];

const S = OrganizationStatus;

export const ORGANIZATION_TRANSITIONS: Readonly<
  Record<
    OrganizationTransition,
    { readonly from: readonly OrganizationStatus[]; readonly to: OrganizationStatus }
  >
> = {
  submit_for_verification: { from: [S.Draft], to: S.PendingVerification },
  activate: { from: [S.Draft, S.PendingVerification], to: S.Active },
  return_to_draft: { from: [S.PendingVerification], to: S.Draft },
  suspend: { from: [S.Active], to: S.Suspended },
  reinstate: { from: [S.Suspended], to: S.Active },
  close: { from: [S.Draft, S.PendingVerification, S.Active, S.Suspended], to: S.Closed },
};

/** The state a transition leads to from `status`, or null when it is not permitted. */
export function nextStatus(
  status: OrganizationStatus,
  transition: OrganizationTransition,
): OrganizationStatus | null {
  const rule = ORGANIZATION_TRANSITIONS[transition];
  return rule.from.includes(status) ? rule.to : null;
}

/**
 * ORG-004: only an active organization publishes listings or receives
 * payouts. Suspension keeps what the organization already owes and is owed
 * (ORG-005); it stops new action.
 */
export function mayAct(status: OrganizationStatus): boolean {
  return status === OrganizationStatus.Active;
}

/** Members may be invited and join while the organization is being set up or trading. */
export function acceptsMembers(status: OrganizationStatus): boolean {
  return (
    status === OrganizationStatus.Draft ||
    status === OrganizationStatus.PendingVerification ||
    status === OrganizationStatus.Active
  );
}
