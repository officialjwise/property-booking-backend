import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * What each person has been told in the app (MSG-013, MSG-015, MSG-029).
 *
 * - `user_notifications_once` keeps a redelivered event to one notification
 *   a person.
 * - `user_notifications_one_unread_conversation` keeps new messages to one
 *   unread notification a conversation.
 * - It is one person's own record, deleted with their account (ACC-036), so
 *   `about_organization_id` only says where a notification leads.
 */
export class UserNotifications1797570000000 implements MigrationInterface {
  name = 'UserNotifications1797570000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE user_notifications (
        id                     uuid         PRIMARY KEY,
        user_id                uuid         NOT NULL REFERENCES users (id),
        kind                   text         NOT NULL,
        subject_type           text         NOT NULL,
        subject_id             uuid         NOT NULL,
        about_organization_id  uuid         NULL REFERENCES organizations (id),
        details                jsonb        NOT NULL,
        source_event_id        uuid         NOT NULL,
        created_at             timestamptz  NOT NULL,
        read_at                timestamptz  NULL,
        CONSTRAINT user_notifications_once UNIQUE (user_id, source_event_id),
        CONSTRAINT user_notifications_kind_valid CHECK (kind IN (
          'reservation_requested',
          'reservation_amended',
          'reservation_accepted',
          'reservation_declined',
          'reservation_expired',
          'reservation_cancelled',
          'message_received',
          'enquiry_received',
          'viewing_requested',
          'viewing_proposed',
          'viewing_confirmed',
          'viewing_cancelled',
          'security',
          'organization_notice'
        )),
        CONSTRAINT user_notifications_subject_type_valid CHECK (subject_type IN (
          'booking', 'conversation', 'lead', 'viewing', 'account', 'organization'
        )),
        CONSTRAINT user_notifications_details_object CHECK (jsonb_typeof(details) = 'object')
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX user_notifications_one_unread_conversation
        ON user_notifications (user_id, subject_id)
        WHERE kind = 'message_received' AND read_at IS NULL
    `);
    await queryRunner.query(`
      CREATE INDEX user_notifications_newest_idx
        ON user_notifications (user_id, created_at DESC, id DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX user_notifications_unread_idx
        ON user_notifications (user_id, created_at DESC, id DESC)
        WHERE read_at IS NULL
    `);
    await queryRunner.query(`
      CREATE INDEX user_notifications_organization_idx
        ON user_notifications (about_organization_id)
        WHERE about_organization_id IS NOT NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE user_notifications`);
  }
}
