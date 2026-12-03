import type { OrganizationRole, OwnerKind } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import type { OrganizationScope, UserSubject } from '@/modules/authorization/public';
import type { OrganizationEntity } from '../../infrastructure/organization.entities';
import { OrganizationTables } from '../../infrastructure/organization-tables';

/** An organization as the API presents it to one caller. */
export interface OrganizationRecord {
  readonly organization: OrganizationEntity;
  readonly ownerKind: OwnerKind | null;
  /** The caller's role in it; null for staff reading from outside. */
  readonly myRole: OrganizationRole | null;
}

export function roleIn(subject: UserSubject, organizationId: string): OrganizationRole | null {
  return (
    subject.memberships.find((membership) => membership.organizationId === organizationId)?.role ??
    null
  );
}

/** Owner kinds for a page of organizations, read in one query. */
export async function ownerKindsOf(
  manager: EntityManager,
  scope: OrganizationScope,
  organizations: readonly OrganizationEntity[],
): Promise<ReadonlyMap<string, OwnerKind>> {
  const owners = organizations.filter((organization) => organization.type === 'owner');
  if (owners.length === 0) {
    return new Map();
  }
  const profiles = await OrganizationTables.ownerProfiles.find(
    manager,
    scope.restrictTo(owners.map((organization) => organization.id)),
  );
  return new Map(profiles.map((profile) => [profile.organizationId, profile.ownerKind]));
}
