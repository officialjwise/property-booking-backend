import {
  InvitationStatus,
  OrganizationRole,
  type MembershipStatus,
} from '@officialjwise/property-booking-contracts';

/** How long an invitation stays open (ORG-010). The database allows thirty days at most. */
export const INVITATION_LIFETIME_DAYS = 14;

/** A membership as it stands before a change. */
export interface MembershipState {
  readonly role: OrganizationRole;
  readonly status: MembershipStatus;
}

/** A change to one membership: a new role, or removal. */
export type MembershipChange =
  { readonly kind: 'role'; readonly role: OrganizationRole } | { readonly kind: 'removal' };

/**
 * ORG-011: true when the change would leave the organization with no active
 * administrator. `activeAdministrators` counts the organization's active
 * administrators, this membership included, read under the organization's
 * lock so that two changes cannot each count the other's administrator.
 */
export function leavesNoAdministrator(
  membership: MembershipState,
  change: MembershipChange,
  activeAdministrators: number,
): boolean {
  const isActiveAdministrator =
    membership.status === 'active' && membership.role === OrganizationRole.Administrator;
  const staysAdministrator =
    change.kind === 'role' && change.role === OrganizationRole.Administrator;
  return isActiveAdministrator && !staysAdministrator && activeAdministrators <= 1;
}

/** An invitation's status as a reader sees it: pending past its expiry reads expired. */
export function invitationStatus(
  stored: 'pending' | 'accepted' | 'revoked',
  expiresAt: Date,
  now: Date,
): InvitationStatus {
  if (stored === 'pending' && expiresAt.getTime() <= now.getTime()) {
    return InvitationStatus.Expired;
  }
  return stored;
}

/** Addresses compare as the account's normalised address does: trimmed, lower case. */
export function normaliseEmail(address: string): string {
  return address.trim().toLowerCase();
}
