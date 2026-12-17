import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  isUuid,
  type CursorPage,
  type OrganizationsQuery,
  type OwnerKind,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { countByValue } from '@/common/database/figures';
import { containing } from '@/common/database/text-match';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import type { OrganizationEntity } from '../../infrastructure/organization.entities';
import { OrganizationTables } from '../../infrastructure/organization-tables';
import { ORGANIZATION_READER_ROLES, activeMembershipsOf } from '../shared/organization-access';
import { ownerKindsOf } from './organization-record';

export interface DirectoryOrganization {
  readonly organization: OrganizationEntity;
  readonly ownerKind: OwnerKind | null;
  readonly memberCount: number;
}

/**
 * `GET /admin/organizations`. Every organization, newest first, for the
 * staff who may already open any one of them by its id.
 */
@Injectable()
export class OrganizationDirectory {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async list(
    subject: UserSubject,
    query: OrganizationsQuery,
  ): Promise<CursorPage<DirectoryOrganization>> {
    this.authorization.ensure(subject, Action.OrganizationDirectoryRead, {
      type: 'platform_setting',
    });
    const manager = this.dataSource.manager;
    let scope = OrganizationScope.platformWide(subject, ORGANIZATION_READER_ROLES);
    if (query.memberId !== undefined) {
      const memberships = await activeMembershipsOf(manager, query.memberId);
      scope = scope.restrictTo(memberships.map((membership) => membership.organizationId));
    }
    const builder = OrganizationTables.organizations.createQueryBuilder(
      manager,
      scope,
      'organization',
    );
    if (query.query !== undefined) {
      if (isUuid(query.query)) {
        builder.andWhere('organization.id = :id', { id: query.query });
      } else {
        builder.andWhere(
          '(organization.displayName ILIKE :text OR organization.legalName ILIKE :text)',
          { text: containing(query.query) },
        );
      }
    }
    if (query.status !== undefined) {
      builder.andWhere('organization.status = :status', { status: query.status });
    }
    if (query.type !== undefined) {
      builder.andWhere('organization.type = :type', { type: query.type });
    }
    const rows = await keysetPage(builder, 'organization', 'createdAt', query).getMany();
    const shown = scope.restrictTo(rows.map((row) => row.id));
    const [ownerKinds, members] = await Promise.all([
      ownerKindsOf(manager, shown, rows),
      countByValue(
        OrganizationTables.memberships
          .createQueryBuilder(manager, shown, 'member')
          .andWhere('member.status = :active', { active: 'active' }),
        'member',
        'organizationId',
      ),
    ]);
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.createdAt, id: row.id }),
      (organization) => ({
        organization,
        ownerKind: ownerKinds.get(organization.id) ?? null,
        memberCount: members.get(organization.id) ?? 0,
      }),
    );
  }

  /** How many organizations have each status, or are of each type. The overview authorizes its caller. */
  async countBy(
    manager: EntityManager,
    property: 'status' | 'type',
  ): Promise<ReadonlyMap<string, number>> {
    return countByValue(
      OrganizationTables.organizations.createQueryBuilder(
        manager,
        OrganizationScope.forSystem('staff-overview'),
        'organization',
      ),
      'organization',
      property,
    );
  }
}
