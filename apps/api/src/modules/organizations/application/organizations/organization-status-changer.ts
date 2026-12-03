import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  OrganizationStatus,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { OutboxService } from '@/modules/outbox/public';
import { OrganizationTransition, nextStatus } from '../../domain/organization-lifecycle';
import type { OrganizationEntity } from '../../infrastructure/organization.entities';
import { OrganizationTables } from '../../infrastructure/organization-tables';
import {
  ORGANIZATION_AGGREGATE,
  OrganizationEvent,
  type OrganizationStatusChangedPayload,
} from '../organization-events';
import { ORGANIZATION_ENFORCER_ROLES, lockOrganization } from '../shared/organization-access';
import { OrganizationStatusHooks } from './organization-status-hooks';

export interface OrganizationStatusChange {
  readonly organizationId: string;
  readonly from: OrganizationStatus;
  readonly status: OrganizationStatus;
  readonly changedAt: Date;
}

type StaffTransition = 'suspend' | 'reinstate' | 'close';

const STAFF_ACTIONS = {
  suspend: Action.OrganizationSuspend,
  reinstate: Action.OrganizationReinstate,
  close: Action.OrganizationClose,
} as const;

interface Cause {
  readonly reason: string;
  readonly actorType: 'user' | 'system';
  readonly actorId: string | null;
}

/**
 * Moves an organization through its lifecycle (ORG-003), audited with the
 * actor and the reason, and published so that what depends on the
 * organization's standing reacts: its members are told (ORG-019), and from
 * phase 3 its listings leave public view when it stops being active
 * (ORG-005). Whether it may act is read from its status at the moment of
 * asking, so the change itself takes effect at once.
 */
@Injectable()
export class OrganizationStatusChanger {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly hooks: OrganizationStatusHooks,
  ) {}

  /** Platform staff suspending, reinstating or closing an organization. */
  async applyByStaff(
    subject: UserSubject,
    organizationId: string,
    transition: StaffTransition,
    reason: string,
  ): Promise<OrganizationStatusChange> {
    // Before the organization is looked up, so a refusal never depends on
    // whether it exists.
    this.authorization.ensure(subject, STAFF_ACTIONS[transition], {
      type: 'organization',
      id: organizationId,
    });
    const scope = OrganizationScope.platformWide(subject, ORGANIZATION_ENFORCER_ROLES);
    return this.dataSource.transaction(async (manager) => {
      const organization = await lockOrganization(manager, scope, organizationId);
      if (!organization) {
        throw notFound('Organization');
      }
      return this.apply(manager, organization, transition, {
        reason,
        actorType: 'user',
        actorId: subject.userId,
      });
    });
  }

  /**
   * The system moving an organization in reaction to a committed event, in
   * the caller's transaction. Returns null when the transition no longer
   * applies, which is how a redelivered event becomes a no-op.
   */
  async applyBySystem(
    manager: EntityManager,
    organizationId: string,
    transition: OrganizationTransition,
    reason: string,
  ): Promise<OrganizationStatusChange | null> {
    const scope = OrganizationScope.forSystem('event-reaction', [organizationId]);
    const organization = await lockOrganization(manager, scope, organizationId);
    if (!organization || nextStatus(organization.status, transition) === null) {
      return null;
    }
    return this.apply(manager, organization, transition, {
      reason,
      actorType: 'system',
      actorId: null,
    });
  }

  private async apply(
    manager: EntityManager,
    organization: OrganizationEntity,
    transition: OrganizationTransition,
    cause: Cause,
  ): Promise<OrganizationStatusChange> {
    const to = nextStatus(organization.status, transition);
    if (to === null) {
      throw new AppError(
        ErrorCode.ORGANIZATION_STATE_INVALID,
        `An organization that is ${organization.status.replace('_', ' ')} cannot ${transition.replace(/_/g, ' ')}.`,
      );
    }
    const now = this.clock.now();
    const scope = OrganizationScope.forSystem('event-reaction', [organization.id]);
    await OrganizationTables.organizations.update(
      manager,
      scope,
      {},
      {
        status: to,
        updatedAt: now,
        ...(to === OrganizationStatus.Active
          ? { activatedAt: organization.activatedAt ?? now, suspendedAt: null }
          : {}),
        ...(to === OrganizationStatus.Suspended ? { suspendedAt: now } : {}),
        ...(to === OrganizationStatus.Closed ? { closedAt: now } : {}),
      },
    );
    await this.hooks.changed(manager, {
      organizationId: organization.id,
      from: organization.status,
      to,
    });
    await this.audit.record(
      {
        action: AuditAction.OrganizationStatusChanged,
        actorType: cause.actorType,
        actorId: cause.actorId,
        organizationId: organization.id,
        targetType: 'organization',
        targetId: organization.id,
        reason: cause.reason,
        metadata: { from: organization.status, to, transition },
      },
      manager,
    );
    const payload: OrganizationStatusChangedPayload = {
      organizationId: organization.id,
      from: organization.status,
      to,
      transition,
      reason: cause.reason,
      occurredAt: now.toISOString(),
    };
    await this.outbox.publish(
      {
        aggregateType: ORGANIZATION_AGGREGATE,
        aggregateId: organization.id,
        eventType: OrganizationEvent.StatusChanged,
        payload: { ...payload },
      },
      manager,
    );
    return {
      organizationId: organization.id,
      from: organization.status,
      status: to,
      changedAt: now,
    };
  }
}

/** `POST /admin/organizations/{id}/suspensions`. ORG-005: obligations stay; new action stops. */
@Injectable()
export class SuspendOrganizationUseCase {
  constructor(private readonly changer: OrganizationStatusChanger) {}

  execute(subject: UserSubject, organizationId: string, reason: string) {
    return this.changer.applyByStaff(
      subject,
      organizationId,
      OrganizationTransition.Suspend,
      reason,
    );
  }
}

/** `POST /admin/organizations/{id}/reinstatements`. */
@Injectable()
export class ReinstateOrganizationUseCase {
  constructor(private readonly changer: OrganizationStatusChanger) {}

  execute(subject: UserSubject, organizationId: string, reason: string) {
    return this.changer.applyByStaff(
      subject,
      organizationId,
      OrganizationTransition.Reinstate,
      reason,
    );
  }
}

/** `POST /admin/organizations/{id}/closures`. Final. Members keep read access to the record. */
@Injectable()
export class CloseOrganizationUseCase {
  constructor(private readonly changer: OrganizationStatusChanger) {}

  execute(subject: UserSubject, organizationId: string, reason: string) {
    return this.changer.applyByStaff(subject, organizationId, OrganizationTransition.Close, reason);
  }
}
