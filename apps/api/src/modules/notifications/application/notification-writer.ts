import { randomUUID } from 'node:crypto';
import type {
  NotificationKind,
  NotificationSubjectType,
} from '@officialjwise/property-booking-contracts';
import { IsNull, type EntityManager } from 'typeorm';
import { UserNotificationEntity } from '../infrastructure/user-notification.entity';

export interface NotificationInput {
  readonly userId: string;
  readonly kind: NotificationKind;
  readonly subject: { readonly type: NotificationSubjectType; readonly id: string };
  readonly organizationId: string | null;
  /** Identifiers, dates and codes. Never a message's words, a credential or an address (MSG-018). */
  readonly details?: Readonly<Record<string, string>>;
  /** The outbox event being handled. A second delivery of it writes nothing. */
  readonly sourceEventId: string;
  readonly at: Date;
}

/**
 * Tells one person something in the app. Called by the outbox handlers of
 * the module it is about (MSG-016). The database keeps it to once per event
 * and person (MSG-015), and to one unread `message_received` per
 * conversation, so a lively conversation is one notification and not fifty.
 * An account closed since the event is told nothing: the row lock makes a
 * closure under way finish first, or wait and then erase this.
 */
export async function notify(manager: EntityManager, input: NotificationInput): Promise<void> {
  await manager.query(
    `INSERT INTO user_notifications
       (id, user_id, kind, subject_type, subject_id, about_organization_id, details, source_event_id, created_at)
     SELECT $1::uuid, recipient.id, $3::text, $4::text, $5::uuid, $6::uuid, $7::jsonb, $8::uuid, $9::timestamptz
       FROM (SELECT id FROM users WHERE id = $2 AND status <> 'closed' FOR SHARE) recipient
     ON CONFLICT DO NOTHING`,
    [
      randomUUID(),
      input.userId,
      input.kind,
      input.subject.type,
      input.subject.id,
      input.organizationId,
      JSON.stringify(input.details ?? {}),
      input.sourceEventId,
      input.at,
    ],
  );
}

/** The person has seen the thing itself, so what told them of it is read. */
export async function readNotificationsAbout(
  manager: EntityManager,
  userId: string,
  kind: NotificationKind,
  subjectId: string,
  at: Date,
): Promise<void> {
  await manager
    .getRepository(UserNotificationEntity)
    .update({ userId, kind, subjectId, readAt: IsNull() }, { readAt: at });
}

/** A closed account keeps no record of what its person was told (ACC-036). */
export async function forgetNotifications(manager: EntityManager, userId: string): Promise<void> {
  await manager.getRepository(UserNotificationEntity).delete({ userId });
}
