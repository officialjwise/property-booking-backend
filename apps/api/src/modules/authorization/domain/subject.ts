import {
  AssuranceLevel,
  type AuthenticationMethod,
  type OrganizationRole,
  type PartnerScope,
  type PlatformRole,
  type UserStatus,
} from '@officialjwise/property-booking-contracts';

/**
 * Who is acting.
 *
 * One account is one person. Platform roles and organization memberships hang
 * off the account rather than creating separate account types, because a
 * person is often a guest, an owner and an agency employee at the same time.
 */

export interface OrganizationMembership {
  readonly organizationId: string;
  readonly role: OrganizationRole;
}

export interface SubjectAuthentication {
  readonly assuranceLevel: AssuranceLevel;
  readonly methods: readonly AuthenticationMethod[];
  readonly authenticatedAt: Date;
  /** The last step-up re-authentication in this session, if any. */
  readonly stepUpAt: Date | null;
}

export interface UserSubject {
  readonly kind: 'user';
  readonly userId: string;
  readonly sessionId: string;
  readonly userStatus: UserStatus;
  /** Roles held on the account, whether or not this session can use them. */
  readonly assignedPlatformRoles: readonly PlatformRole[];
  /**
   * Roles usable in this session. Empty unless the session is multi-factor:
   * a staff role exercised from a password-only session is the exact thing
   * ACC-025 and ADM-002 exist to prevent.
   */
  readonly platformRoles: readonly PlatformRole[];
  readonly memberships: readonly OrganizationMembership[];
  readonly authentication: SubjectAuthentication;
  /** Set when a support agent is acting as this user. Always audited. */
  readonly impersonatorId: string | null;
}

/** A contracted partner calling with its own credentials. Built in phase 8. */
export interface PartnerSubject {
  readonly kind: 'partner';
  readonly partnerId: string;
  readonly scopes: readonly PartnerScope[];
}

export interface AnonymousSubject {
  readonly kind: 'anonymous';
}

export type Subject = UserSubject | PartnerSubject | AnonymousSubject;

export const ANONYMOUS: AnonymousSubject = Object.freeze({ kind: 'anonymous' });

export interface UserSubjectInput {
  readonly userId: string;
  readonly sessionId: string;
  readonly userStatus: UserStatus;
  readonly assignedPlatformRoles: readonly PlatformRole[];
  readonly memberships: readonly OrganizationMembership[];
  readonly authentication: SubjectAuthentication;
  readonly impersonatorId?: string | null;
}

/**
 * The only way to build a user subject, so effective roles are always derived
 * from the session's assurance level and never assembled by hand.
 */
export function userSubject(input: UserSubjectInput): UserSubject {
  const isMultiFactor = input.authentication.assuranceLevel === AssuranceLevel.MultiFactor;
  return Object.freeze({
    kind: 'user' as const,
    userId: input.userId,
    sessionId: input.sessionId,
    userStatus: input.userStatus,
    assignedPlatformRoles: Object.freeze([...input.assignedPlatformRoles]),
    platformRoles: Object.freeze(isMultiFactor ? [...input.assignedPlatformRoles] : []),
    memberships: Object.freeze([...input.memberships]),
    authentication: Object.freeze({ ...input.authentication }),
    impersonatorId: input.impersonatorId ?? null,
  });
}

export function holdsEffectiveRole(subject: UserSubject, roles: readonly PlatformRole[]): boolean {
  return subject.platformRoles.some((role) => roles.includes(role));
}

/** Holds one of the roles on the account, but cannot use it in this session. */
export function holdsInertRole(subject: UserSubject, roles: readonly PlatformRole[]): boolean {
  return (
    !holdsEffectiveRole(subject, roles) &&
    subject.assignedPlatformRoles.some((role) => roles.includes(role))
  );
}
