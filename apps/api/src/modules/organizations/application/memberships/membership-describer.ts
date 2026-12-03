import { Injectable } from '@nestjs/common';
import { In, type EntityManager } from 'typeorm';
import type { OrganizationScope } from '@/modules/authorization/public';
import { AccountDirectory } from '@/modules/identity/public';
import type { OrganizationMembershipEntity } from '../../infrastructure/organization.entities';
import { OrganizationTables } from '../../infrastructure/organization-tables';
import { AgentLicences, type AgentProfileRecord } from '../profiles/agent-licences';

/** A membership with what the member list shows beside it. */
export interface MembershipRecord {
  readonly membership: OrganizationMembershipEntity;
  /** Null for an account closed and anonymised since. */
  readonly displayName: string | null;
  readonly agentProfile: AgentProfileRecord | null;
}

/** Names and agent profiles for a page of memberships, in a fixed number of queries. */
@Injectable()
export class MembershipDescriber {
  constructor(
    private readonly directory: AccountDirectory,
    private readonly licences: AgentLicences,
  ) {}

  async describe(
    manager: EntityManager,
    scope: OrganizationScope,
    memberships: readonly OrganizationMembershipEntity[],
  ): Promise<MembershipRecord[]> {
    if (memberships.length === 0) {
      return [];
    }
    const names = await this.directory.displayNamesOf(
      manager,
      memberships.map((membership) => membership.userId),
    );
    const organizationIds = [
      ...new Set(memberships.map((membership) => membership.organizationId)),
    ];
    const profiles = await OrganizationTables.agentProfiles.find(
      manager,
      scope.restrictTo(organizationIds),
      { where: { userId: In(memberships.map((membership) => membership.userId)) } },
    );
    const described = await this.licences.describe(manager, profiles);
    const profileOf = new Map(
      [...described.values()].map((record) => [
        `${record.profile.organizationId}/${record.profile.userId}`,
        record,
      ]),
    );
    return memberships.map((membership) => ({
      membership,
      displayName: names.get(membership.userId) ?? null,
      agentProfile: profileOf.get(`${membership.organizationId}/${membership.userId}`) ?? null,
    }));
  }
}
