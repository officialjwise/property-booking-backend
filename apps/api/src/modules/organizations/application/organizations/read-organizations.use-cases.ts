import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { CursorPage, CursorPageQuery } from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { notFound } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { OrganizationTables } from '../../infrastructure/organization-tables';
import { ORGANIZATION_READER_ROLES, scopeOf } from '../shared/organization-access';
import { ownerKindsOf, roleIn, type OrganizationRecord } from './organization-record';

/** `GET /organizations/{organizationId}`. Members, and staff with a reason to look. */
@Injectable()
export class GetOrganizationUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, organizationId: string): Promise<OrganizationRecord> {
    this.authorization.ensure(subject, Action.OrganizationRead, {
      type: 'organization',
      id: organizationId,
    });
    const manager = this.dataSource.manager;
    const scope = scopeOf(subject, ORGANIZATION_READER_ROLES).narrowTo(organizationId);
    const organization = await OrganizationTables.organizations.findOne(manager, scope, {});
    if (!organization) {
      throw notFound('Organization');
    }
    const ownerKinds = await ownerKindsOf(manager, scope, [organization]);
    return {
      organization,
      ownerKind: ownerKinds.get(organization.id) ?? null,
      myRole: roleIn(subject, organizationId),
    };
  }
}

/** `GET /organizations`. The organizations the caller belongs to, newest first. */
@Injectable()
export class ListMyOrganizationsUseCase {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async execute(
    subject: UserSubject,
    query: CursorPageQuery,
  ): Promise<CursorPage<OrganizationRecord>> {
    const manager = this.dataSource.manager;
    // Members only, even for staff: this is "mine", not a directory.
    const scope = OrganizationScope.ofSubject(subject);
    const rows = await keysetPage(
      OrganizationTables.organizations.createQueryBuilder(manager, scope, 'organization'),
      'organization',
      'createdAt',
      query,
    ).getMany();
    const ownerKinds = await ownerKindsOf(manager, scope, rows);
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.createdAt, id: row.id }),
      (organization) => ({
        organization,
        ownerKind: ownerKinds.get(organization.id) ?? null,
        myRole: roleIn(subject, organization.id),
      }),
    );
  }
}
