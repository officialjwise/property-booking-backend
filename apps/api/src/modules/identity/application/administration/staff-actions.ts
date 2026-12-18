import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { AuditAction, PlatformRole } from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { AuditService } from '@/modules/audit/public';
import type { UserSubject } from '@/modules/authorization/public';
import { OutboxService } from '@/modules/outbox/public';
import {
  IdentityEvent,
  USER_AGGREGATE,
  type SecurityNotice,
} from '../notifications/identity-events';
import { lockStaffActions } from '../shared/account-locks';
import { currentStanding } from '../shared/current-standing';
import type { RequestOrigin } from '../shared/request-origin';

export interface StaffActionRecord {
  readonly actor: UserSubject;
  readonly action: AuditAction;
  readonly targetUserId: string;
  /** What the person acted on is told. */
  readonly notice: SecurityNotice;
  /** Strings the notice carries, in the app and the email: never a name, an address or a message's words. */
  readonly noticeDetails?: Readonly<Record<string, string>>;
  readonly origin: RequestOrigin;
  readonly metadata: Record<string, unknown>;
  /** Why, in the audit trail's own column, where staff read it. */
  readonly reason?: string;
  /** The staff role the action needs, when only one does. */
  readonly actorRole?: PlatformRole;
}

/**
 * The frame every staff action on an account runs in. ADM-001, ADM-004.
 *
 * One transaction, holding the staff-actions lock, with the actor's standing
 * re-read under it. The session that authenticated the request was checked a
 * moment ago, but another administrator may have suspended or demoted the
 * actor since. Deciding on the standing as it is now, while nobody else can
 * change it, is what stops two administrators removing each other at once.
 */
@Injectable()
export class StaffActions {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  run<T>(
    subject: UserSubject,
    work: (manager: EntityManager, actor: UserSubject) => Promise<T>,
  ): Promise<T> {
    return this.dataSource.transaction(async (manager) => {
      await lockStaffActions(manager);
      return work(manager, await currentStanding(manager, subject));
    });
  }

  /** Audits the action and tells the person it was taken on, in the action's transaction. */
  async record(manager: EntityManager, record: StaffActionRecord): Promise<void> {
    await this.audit.record(
      {
        action: record.action,
        actorType: 'user',
        actorId: record.actor.userId,
        actorRole: record.actorRole,
        reason: record.reason,
        targetType: 'user',
        targetId: record.targetUserId,
        sourceIp: record.origin.sourceAddress,
        metadata: record.metadata,
      },
      manager,
    );
    await this.outbox.publish(
      {
        aggregateType: USER_AGGREGATE,
        aggregateId: record.targetUserId,
        eventType: IdentityEvent.SecurityNoticeRaised,
        payload: record.noticeDetails
          ? { notice: record.notice, details: record.noticeDetails }
          : { notice: record.notice },
      },
      manager,
    );
  }
}
