import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  NotificationKind,
  NotificationSubjectType,
  UserStatus,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { forgetNotifications, notify } from '@/modules/notifications/public';
import { OutboxHandlerRegistry, type OutboxEventEntity } from '@/modules/outbox/public';
import { AccountStatusHooks } from '../administration/account-status-hooks';
import { IdentityEvent, noticeDetailsOf } from './identity-events';

/**
 * A security notice, in the app as well as by email (MSG-013), and the end
 * of every notification when its person closes the account.
 */
@Injectable()
export class SecurityNotifications implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly registry: OutboxHandlerRegistry,
    private readonly accounts: AccountStatusHooks,
  ) {}

  onModuleInit(): void {
    this.registry.registerFirst(IdentityEvent.SecurityNoticeRaised, (event) => this.handle(event));
    this.accounts.onStatusChange(async (manager, change) => {
      if (change.to === UserStatus.Closed) {
        await forgetNotifications(manager, change.userId);
      }
    });
  }

  private async handle(event: OutboxEventEntity): Promise<void> {
    await notify(this.dataSource.manager, {
      userId: event.aggregateId,
      kind: NotificationKind.Security,
      subject: { type: NotificationSubjectType.Account, id: event.aggregateId },
      organizationId: null,
      details: { ...noticeDetailsOf(event), notice: String(event.payload['notice']) },
      sourceEventId: event.id,
      at: this.clock.now(),
    });
  }
}
