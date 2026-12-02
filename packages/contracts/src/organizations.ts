import type { IsoDate, IsoDateTime, Uuid } from './common/branded';
import type {
  InvitationStatus,
  LicenceStatus,
  MembershipStatus,
  OrganizationNoticeKind,
  OrganizationRole,
  OrganizationStatus,
  OrganizationType,
  OwnerKind,
} from './enums';

/**
 * Organization contracts.
 *
 * The organization is the boundary of data access and the employer of agents.
 * It is not, by itself, authority over any property: that comes from ownership
 * or a mandate. Every path below is relative to `/api/v1`.
 */

/* ------------------------------------------------------------ organizations */

/**
 * `POST /organizations`. The organization starts as `draft` and the caller
 * becomes its first administrator. It becomes `active` when an
 * `organization_legal` verification of it is approved.
 */
export interface CreateOrganizationRequest {
  readonly type: OrganizationType;
  /** As registered. 1 to 200 characters. */
  readonly legalName: string;
  /** As shown to the public. 1 to 100 characters. */
  readonly displayName: string;
  /** ISO 3166-1 alpha-2 code of the market it trades in, for example `GH`. */
  readonly countryCode: string;
  /** Required for an `owner` organization, refused for any other type. */
  readonly ownerKind?: OwnerKind;
}

export interface OrganizationView {
  readonly id: Uuid;
  readonly type: OrganizationType;
  readonly status: OrganizationStatus;
  readonly legalName: string;
  readonly displayName: string;
  readonly countryCode: string;
  /** Present for an `owner` organization. */
  readonly ownerKind: OwnerKind | null;
  /** The caller's role in it. Null for platform staff reading it from outside. */
  readonly myRole: OrganizationRole | null;
  readonly createdAt: IsoDateTime;
  readonly activatedAt: IsoDateTime | null;
  readonly suspendedAt: IsoDateTime | null;
  readonly closedAt: IsoDateTime | null;
}

/** `POST /admin/organizations/{id}/suspensions`, `/reinstatements` and `/closures`. */
export interface OrganizationStatusChangeRequest {
  /** Recorded in the audit trail. 3 to 500 characters. */
  readonly reason: string;
}

export interface OrganizationStatusChangeResponse {
  readonly organizationId: Uuid;
  readonly status: OrganizationStatus;
  readonly changedAt: IsoDateTime;
}

/* -------------------------------------------------------------- memberships */

/**
 * `GET /organizations/{id}/memberships`, and the body of a role change. A
 * removed membership is kept with its history and is not listed.
 */
export interface MembershipView {
  readonly id: Uuid;
  readonly organizationId: Uuid;
  readonly userId: Uuid;
  /** Null when the account has been closed and anonymised. */
  readonly displayName: string | null;
  readonly role: OrganizationRole;
  readonly status: MembershipStatus;
  readonly joinedAt: IsoDateTime;
  /** Present once licence details are recorded for the member. */
  readonly agentProfile: AgentProfileView | null;
}

/**
 * `PATCH /organizations/{id}/memberships/{membershipId}`. Demoting the last
 * administrator is refused with `409 LAST_ADMINISTRATOR`.
 */
export interface ChangeMembershipRoleRequest {
  readonly role: OrganizationRole;
}

/* -------------------------------------------------------------- invitations */

/**
 * `POST /organizations/{id}/invitations`. Administrators only. The person
 * sees the invitation at `GET /me/organization-invitations` once signed in
 * with that address. It lapses after fourteen days.
 */
export interface CreateInvitationRequest {
  readonly email: string;
  readonly role: OrganizationRole;
}

export interface InvitationView {
  readonly id: Uuid;
  readonly organizationId: Uuid;
  readonly organizationDisplayName: string;
  /** Present to the organization's administrators and the invitee while pending; null afterwards. */
  readonly email: string | null;
  readonly role: OrganizationRole;
  readonly status: InvitationStatus;
  readonly createdAt: IsoDateTime;
  readonly expiresAt: IsoDateTime;
}

/* ----------------------------------------------------------- agent profiles */

/**
 * `PUT /organizations/{id}/agent-profiles/{userId}`. Licence details as on the
 * licence. Changing any of them ends the current licence verification: a
 * changed licence must be verified again before it counts.
 */
export interface AgentProfileRequest {
  readonly licenceNumber: string;
  /** For example `broker`, `agent` or `salesperson`, as the issuing authority names it. */
  readonly licenceClass: string;
  readonly issuingAuthority: string;
  /**
   * The last day the licence is valid, a calendar date as printed on it. In a
   * market that licenses agency practice it is read in that market's zone.
   */
  readonly licenceExpiresOn: IsoDate;
}

export interface LicenceView {
  readonly number: string;
  readonly class: string;
  readonly issuingAuthority: string;
  readonly expiresOn: IsoDate;
  /** Derived on every read from the licence verification and the expiry date. */
  readonly status: LicenceStatus;
}

export interface AgentProfileView {
  /** The subject of the licence's `agency_licence` verification case. */
  readonly id: Uuid;
  readonly userId: Uuid;
  readonly licence: LicenceView | null;
  readonly updatedAt: IsoDateTime;
}

/* ------------------------------------------------------------------ notices */

/**
 * One entry in `GET /organizations/{id}/notices`, newest first: something that
 * changed what the organization may do, and why. Members only.
 */
export interface OrganizationNoticeView {
  readonly id: Uuid;
  readonly organizationId: Uuid;
  readonly kind: OrganizationNoticeKind;
  /** Human-readable, as recorded by whoever or whatever caused it. */
  readonly reason: string;
  /** What it is about, for example `{ type: 'mandate', id }`. */
  readonly reference: { readonly type: string; readonly id: Uuid };
  /** Identifiers and statuses only, never personal data, for example the properties and intents a mandate covered. */
  readonly details: Readonly<Record<string, unknown>>;
  readonly createdAt: IsoDateTime;
}

/* ----------------------------------------------------------------- branches */

/** `POST /organizations/{id}/branches`. */
export interface CreateBranchRequest {
  /** Unique within the organization, ignoring case. 1 to 100 characters. */
  readonly name: string;
}

export interface BranchView {
  readonly id: Uuid;
  readonly organizationId: Uuid;
  readonly name: string;
  readonly createdAt: IsoDateTime;
}
