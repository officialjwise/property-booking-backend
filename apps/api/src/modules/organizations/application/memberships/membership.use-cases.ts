import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  OrganizationRole,
  OrganizationStatus,
  type CursorPage,
  type MembershipsQuery,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  type OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { OutboxService } from '@/modules/outbox/public';
import { leavesNoAdministrator, type MembershipChange } from '../../domain/memberships';
import type { OrganizationMembershipEntity } from '../../infrastructure/organization.entities';
import { OrganizationTables } from '../../infrastructure/organization-tables';
import { ORGANIZATION_AGGREGATE, OrganizationEvent } from '../organization-events';
import {
  ORGANIZATION_ENFORCER_ROLES,
  ORGANIZATION_READER_ROLES,
  lockOrganization,
  scopeOf,
  withCurrentMemberships,
} from '../shared/organization-access';
import { MembershipDescriber, type MembershipRecord } from './membership-describer';

/** `GET /organizations/{organizationId}/memberships`. Active members, newest first. */
@Injectable()
export class ListMembershipsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly describer: MembershipDescriber,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    query: MembershipsQuery,
  ): Promise<CursorPage<MembershipRecord>> {
    this.authorization.ensure(subject, Action.MembershipList, {
      type: 'organization',
      id: organizationId,
    });
    const manager = this.dataSource.manager;
    const scope = scopeOf(subject, ORGANIZATION_READER_ROLES).narrowTo(organizationId);
    const builder = OrganizationTables.memberships
      .createQueryBuilder(manager, scope, 'membership')
      .andWhere('membership.status = :status', { status: 'active' });
    if (query.role !== undefined) {
      builder.andWhere('membership.role IN (:...roles)', { roles: query.role });
    }
    const rows = await keysetPage(builder, 'membership', 'joinedAt', query).getMany();
    const page = toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.joinedAt, id: row.id }),
      (row) => row,
    );
    return {
      items: await this.describer.describe(manager, scope, page.items),
      pageInfo: page.pageInfo,
    };
  }
}

/**
 * Changes a member's role or removes them, under the organization's lock and
 * against the actor's memberships as they stand now. ORG-010 to ORG-012.
 */
@Injectable()
export class MembershipChanger {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly describer: MembershipDescriber,
  ) {}

  apply(
    subject: UserSubject,
    organizationId: string,
    membershipId: string,
    change: MembershipChange & { readonly reason?: string },
  ): Promise<MembershipRecord> {
    const scope = scopeOf(subject, ORGANIZATION_ENFORCER_ROLES).narrowTo(organizationId);
    return this.dataSource.transaction(async (manager) => {
      const organization = await lockOrganization(manager, scope, organizationId);
      const membership = organization
        ? await OrganizationTables.memberships.findOne(manager, scope, {
            id: membershipId,
            status: 'active',
          })
        : null;
      if (!organization || !membership) {
        throw notFound('Membership');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(
        actor,
        change.kind === 'role' ? Action.MembershipChangeRole : Action.MembershipRemove,
        {
          type: 'organization_membership',
          organizationId,
          userId: membership.userId,
          role: membership.role,
        },
      );
      if (organization.status === OrganizationStatus.Closed) {
        throw new AppError(
          ErrorCode.ORGANIZATION_STATE_INVALID,
          'A closed organization’s members cannot be changed.',
        );
      }

      // ORG-011, decided on a count taken under the organization's lock, so
      // two administrators demoting each other at once cannot both succeed.
      // The deferred trigger organization_memberships_keep_an_administrator
      // refuses the same thing at commit if this check is ever bypassed.
      const administrators = await OrganizationTables.memberships.count(manager, scope, {
        role: OrganizationRole.Administrator,
        status: 'active',
      });
      if (leavesNoAdministrator(membership, change, administrators)) {
        throw new AppError(
          ErrorCode.LAST_ADMINISTRATOR,
          'An organization needs at least one administrator. Make someone else an administrator first.',
        );
      }

      const now = this.clock.now();
      const updated =
        change.kind === 'role'
          ? await this.changeRole(manager, scope, actor, membership, change.role, now)
          : await this.remove(manager, scope, actor, membership, change.reason ?? null, now);
      const [record] = await this.describer.describe(manager, scope, [updated]);
      return record!;
    });
  }

  private async changeRole(
    manager: EntityManager,
    scope: OrganizationScope,
    actor: UserSubject,
    membership: OrganizationMembershipEntity,
    role: OrganizationRole,
    now: Date,
  ): Promise<OrganizationMembershipEntity> {
    if (membership.role === role) {
      return membership;
    }
    await OrganizationTables.memberships.update(
      manager,
      scope,
      { id: membership.id },
      { role, updatedAt: now },
    );
    await this.audit.record(
      {
        action: AuditAction.OrganizationMemberRoleChanged,
        actorType: 'user',
        actorId: actor.userId,
        organizationId: membership.organizationId,
        targetType: 'organization_membership',
        targetId: membership.id,
        metadata: { userId: membership.userId, from: membership.role, to: role },
      },
      manager,
    );
    return { ...membership, role, updatedAt: now };
  }

  /**
   * ORG-012. Access ends on the member's next request, because memberships
   * are read on every request. The row stays, so what they did remains
   * attributable; their open leads are flagged for reassignment by the
   * event, once leads exist (phase 5).
   */
  private async remove(
    manager: EntityManager,
    scope: OrganizationScope,
    actor: UserSubject,
    membership: OrganizationMembershipEntity,
    reason: string | null,
    now: Date,
  ): Promise<OrganizationMembershipEntity> {
    await OrganizationTables.memberships.update(
      manager,
      scope,
      { id: membership.id },
      {
        status: 'removed',
        removedAt: now,
        removedBy: actor.userId,
        removalReason: reason,
        updatedAt: now,
      },
    );
    await this.audit.record(
      {
        action: AuditAction.OrganizationMemberRemoved,
        actorType: 'user',
        actorId: actor.userId,
        organizationId: membership.organizationId,
        targetType: 'organization_membership',
        targetId: membership.id,
        reason,
        metadata: {
          userId: membership.userId,
          role: membership.role,
          left: actor.userId === membership.userId,
        },
      },
      manager,
    );
    await this.outbox.publish(
      {
        aggregateType: ORGANIZATION_AGGREGATE,
        aggregateId: membership.organizationId,
        eventType: OrganizationEvent.MemberRemoved,
        payload: {
          organizationId: membership.organizationId,
          membershipId: membership.id,
          userId: membership.userId,
          removedAt: now.toISOString(),
        },
      },
      manager,
    );
    return {
      ...membership,
      status: 'removed',
      removedAt: now,
      removedBy: actor.userId,
      removalReason: reason,
      updatedAt: now,
    };
  }
}

/** `PATCH /organizations/{organizationId}/memberships/{membershipId}`. ORG-010, ORG-011. */
@Injectable()
export class ChangeMembershipRoleUseCase {
  constructor(private readonly changer: MembershipChanger) {}

  execute(
    subject: UserSubject,
    organizationId: string,
    membershipId: string,
    role: OrganizationRole,
  ): Promise<MembershipRecord> {
    return this.changer.apply(subject, organizationId, membershipId, { kind: 'role', role });
  }
}

/** `DELETE /organizations/{organizationId}/memberships/{membershipId}`. ORG-011, ORG-012. */
@Injectable()
export class RemoveMembershipUseCase {
  constructor(private readonly changer: MembershipChanger) {}

  async execute(subject: UserSubject, organizationId: string, membershipId: string): Promise<void> {
    await this.changer.apply(subject, organizationId, membershipId, { kind: 'removal' });
  }
}
