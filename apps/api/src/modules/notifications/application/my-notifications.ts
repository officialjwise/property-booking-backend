import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ErrorCode,
  type CursorPage,
  type NotificationsQuery,
} from '@officialjwise/property-booking-contracts';
import { DataSource, IsNull, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { UserNotificationEntity } from '../infrastructure/user-notification.entity';

/** A person's own notifications: to read, and to mark as read. Nobody else's exist here. */
@Injectable()
export class MyNotifications {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
  ) {}

  async list(
    subject: UserSubject,
    query: NotificationsQuery,
  ): Promise<CursorPage<UserNotificationEntity>> {
    this.ensure(subject, Action.NotificationList);
    const builder = this.dataSource
      .getRepository(UserNotificationEntity)
      .createQueryBuilder('notification')
      .where('notification.userId = :userId', { userId: subject.userId });
    if (query.unread === true) {
      builder.andWhere('notification.readAt IS NULL');
    }
    const rows = await keysetPage(builder, 'notification', 'createdAt', query).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.createdAt, id: row.id }),
      (row) => row,
    );
  }

  async unread(subject: UserSubject): Promise<number> {
    this.ensure(subject, Action.NotificationList);
    return this.countUnread(this.dataSource.manager, subject.userId);
  }

  async mark(
    subject: UserSubject,
    notificationId: string,
    isRead: boolean,
  ): Promise<UserNotificationEntity> {
    this.ensure(subject, Action.NotificationChange);
    return this.dataSource.transaction(async (manager) => {
      const notification = await this.find(manager, subject.userId, notificationId);
      if ((notification.readAt !== null) === isRead) {
        return notification;
      }
      notification.readAt = isRead ? this.clock.now() : null;
      return manager.getRepository(UserNotificationEntity).save(notification);
    });
  }

  /** Reads `notificationId` and everything older. Returns how many are still unread. */
  async markThrough(subject: UserSubject, notificationId: string): Promise<number> {
    this.ensure(subject, Action.NotificationChange);
    return this.dataSource.transaction(async (manager) => {
      const last = await this.find(manager, subject.userId, notificationId);
      await manager
        .getRepository(UserNotificationEntity)
        .createQueryBuilder()
        .update()
        .set({ readAt: this.clock.now() })
        .where('user_id = :userId AND read_at IS NULL', { userId: subject.userId })
        .andWhere('(created_at, id) <= (:at, :id)', { at: last.createdAt, id: last.id })
        .execute();
      return this.countUnread(manager, subject.userId);
    });
  }

  private ensure(
    subject: UserSubject,
    action: typeof Action.NotificationList | typeof Action.NotificationChange,
  ): void {
    this.authorization.ensure(subject, action, { type: 'user', id: subject.userId });
  }

  private countUnread(manager: EntityManager, userId: string): Promise<number> {
    return manager
      .getRepository(UserNotificationEntity)
      .count({ where: { userId, readAt: IsNull() } });
  }

  private async find(
    manager: EntityManager,
    userId: string,
    id: string,
  ): Promise<UserNotificationEntity> {
    const notification = await manager.getRepository(UserNotificationEntity).findOne({
      where: { id, userId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!notification) {
      throw new AppError(ErrorCode.NOT_FOUND, 'There is no such notification.');
    }
    return notification;
  }
}
