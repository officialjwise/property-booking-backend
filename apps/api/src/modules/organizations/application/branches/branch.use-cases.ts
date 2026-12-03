import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  OrganizationStatus,
  type CursorPage,
  type CursorPageQuery,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, conflict, notFound } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import type { BranchEntity } from '../../infrastructure/organization.entities';
import { OrganizationTables } from '../../infrastructure/organization-tables';
import {
  ORGANIZATION_READER_ROLES,
  lockOrganization,
  scopeOf,
  withCurrentMemberships,
} from '../shared/organization-access';

/** `POST /organizations/{organizationId}/branches`. ORG-007. Administrators only. */
@Injectable()
export class CreateBranchUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(subject: UserSubject, organizationId: string, name: string): Promise<BranchEntity> {
    const scope = OrganizationScope.ofSubject(subject).narrowTo(organizationId);
    return this.dataSource.transaction(async (manager) => {
      const organization = await lockOrganization(manager, scope, organizationId);
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.BranchCreate, {
        type: 'organization',
        id: organizationId,
      });
      if (!organization) {
        throw notFound('Organization');
      }
      if (organization.status === OrganizationStatus.Closed) {
        throw new AppError(
          ErrorCode.ORGANIZATION_STATE_INVALID,
          'A closed organization cannot open a branch.',
        );
      }
      const trimmed = name.trim();
      const taken = await OrganizationTables.branches
        .createQueryBuilder(manager, scope, 'branch')
        .andWhere('lower(branch.name) = lower(:name)', { name: trimmed })
        .getCount();
      if (taken > 0) {
        throw conflict('The organization already has a branch with that name.');
      }
      const branch = await OrganizationTables.branches.insert(manager, scope, {
        id: randomUUID(),
        organizationId,
        name: trimmed,
        createdBy: actor.userId,
        createdAt: this.clock.now(),
      });
      await this.audit.record(
        {
          action: AuditAction.BranchCreated,
          actorType: 'user',
          actorId: actor.userId,
          organizationId,
          targetType: 'branch',
          targetId: branch.id,
        },
        manager,
      );
      return branch;
    });
  }
}

/** `GET /organizations/{organizationId}/branches`. Members, newest first. */
@Injectable()
export class ListBranchesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<BranchEntity>> {
    this.authorization.ensure(subject, Action.BranchList, {
      type: 'organization',
      id: organizationId,
    });
    const scope = scopeOf(subject, ORGANIZATION_READER_ROLES).narrowTo(organizationId);
    const rows = await keysetPage(
      OrganizationTables.branches.createQueryBuilder(this.dataSource.manager, scope, 'branch'),
      'branch',
      'createdAt',
      query,
    ).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.createdAt, id: row.id }),
      (row) => row,
    );
  }
}
