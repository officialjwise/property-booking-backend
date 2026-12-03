import { PlatformRole } from '@officialjwise/property-booking-contracts';
import { In, type EntityManager } from 'typeorm';
import {
  OrganizationScope,
  holdsEffectiveRole,
  userSubject,
  type OrganizationMembership,
  type UserSubject,
} from '@/modules/authorization/public';
import type { OrganizationEntity } from '../../infrastructure/organization.entities';
import { OrganizationTables } from '../../infrastructure/organization-tables';

/** Staff who may read any organization. Kept in step with `organization.policies.ts`. */
export const ORGANIZATION_READER_ROLES = [
  PlatformRole.Administrator,
  PlatformRole.SupportAgent,
  PlatformRole.VerificationOfficer,
] as const;

/** Staff who may act on any organization's members and status. */
export const ORGANIZATION_ENFORCER_ROLES = [
  PlatformRole.Administrator,
  PlatformRole.SupportAgent,
] as const;

/**
 * The scope a subject reaches an organization's rows with: the organizations
 * it belongs to, or every organization for staff holding one of
 * `staffRoles` in this session. The policy still decides; this only stops a
 * query reaching rows the policy would never allow.
 */
export function scopeOf(
  subject: UserSubject,
  staffRoles: readonly PlatformRole[],
): OrganizationScope {
  return holdsEffectiveRole(subject, staffRoles)
    ? OrganizationScope.platformWide(subject, staffRoles)
    : OrganizationScope.ofSubject(subject);
}

/** A person's active memberships, as they stand in this transaction. */
export async function activeMembershipsOf(
  manager: EntityManager,
  userId: string,
): Promise<OrganizationMembership[]> {
  const rows = await OrganizationTables.memberships.find(
    manager,
    OrganizationScope.forSystem('membership-resolution'),
    { where: { userId, status: 'active' }, order: { joinedAt: 'ASC', id: 'ASC' } },
  );
  return rows.map((row) => ({ organizationId: row.organizationId, role: row.role }));
}

/** An organization's active members and their roles, in the order they joined. */
export async function activeMembersOf(
  manager: EntityManager,
  organizationId: string,
): Promise<Array<{ readonly userId: string; readonly role: OrganizationMembership['role'] }>> {
  const rows = await OrganizationTables.memberships.find(
    manager,
    OrganizationScope.forSystem('eligibility-evaluation', [organizationId]),
    { where: { status: 'active' }, order: { joinedAt: 'ASC', id: 'ASC' } },
  );
  return rows.map((row) => ({ userId: row.userId, role: row.role }));
}

/**
 * Which of `userIds` are active members of the organization in this
 * transaction. A member removed a moment ago is already absent (ORG-012).
 */
export async function activeMembersAmong(
  manager: EntityManager,
  organizationId: string,
  userIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (userIds.length === 0) {
    return new Set();
  }
  const rows = await OrganizationTables.memberships.find(
    manager,
    OrganizationScope.forSystem('eligibility-evaluation', [organizationId]),
    { where: { userId: In([...new Set(userIds)]), status: 'active' } },
  );
  return new Set(rows.map((row) => row.userId));
}

/**
 * The subject with its memberships re-read now. A request is authenticated
 * when it arrives, but a decision that must hold against concurrent change is
 * made later, under the organization's lock: an administrator removed a
 * moment ago must not still act as one. ORG-012.
 */
export async function withCurrentMemberships(
  manager: EntityManager,
  subject: UserSubject,
): Promise<UserSubject> {
  return userSubject({
    userId: subject.userId,
    sessionId: subject.sessionId,
    userStatus: subject.userStatus,
    assignedPlatformRoles: subject.assignedPlatformRoles,
    memberships: await activeMembershipsOf(manager, subject.userId),
    authentication: subject.authentication,
    impersonatorId: subject.impersonatorId,
  });
}

/**
 * Locks the organization row. Every change to an organization's members or
 * status takes this lock first, so changes to one organization queue in one
 * order and none can deadlock another. Returns null when the organization
 * is outside `scope` or does not exist.
 */
export function lockOrganization(
  manager: EntityManager,
  scope: OrganizationScope,
  organizationId: string,
): Promise<OrganizationEntity | null> {
  return OrganizationTables.organizations.findOne(
    manager,
    scope.narrowTo(organizationId),
    {},
    { lock: 'pessimistic_write' },
  );
}
