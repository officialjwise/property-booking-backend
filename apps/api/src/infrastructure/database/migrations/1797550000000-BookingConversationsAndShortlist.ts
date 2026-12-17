import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A conversation about a booking, a server-assigned message sequence, and
 * the shortlist (MSG-001, MSG-002, MSG-004, MSG-005, SEA-034).
 *
 * - A conversation is about exactly one thing: a lead, as before, or a
 *   booking. `conversations_one_context` says so, and each booking has at
 *   most one (`conversations_one_per_booking`).
 * - Every message carries its place in its conversation, from 1 with no
 *   gaps, given under the conversation's row lock. The messages already sent
 *   are numbered in the order they have been shown in. They are append-only
 *   (`conversation_messages_append_only`), so the trigger stands aside for
 *   that one statement and is back before the transaction ends: no word of
 *   any message changes.
 * - A read marker says how far in that sequence its person has read, so two
 *   messages in one millisecond are never counted as one.
 * - `saved_listings` is one person's own list, not an organization's record.
 *   A saved listing grants nothing and is deleted outright when its person
 *   removes it or closes the account.
 */
export class BookingConversationsAndShortlist1797550000000 implements MigrationInterface {
  name = 'BookingConversationsAndShortlist1797550000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    /* ------------------------------------------------------- conversations */
    await queryRunner.query(`ALTER TABLE conversations ALTER COLUMN lead_id DROP NOT NULL`);
    await queryRunner.query(
      `ALTER TABLE conversations ADD COLUMN booking_id uuid REFERENCES bookings (id)`,
    );
    await queryRunner.query(`
      ALTER TABLE conversations
        ADD CONSTRAINT conversations_one_per_booking UNIQUE (booking_id),
        ADD CONSTRAINT conversations_one_context CHECK (num_nonnulls(lead_id, booking_id) = 1)
    `);
    // Both inboxes are read latest message first.
    await queryRunner.query(`
      CREATE INDEX conversations_organization_recent_idx
        ON conversations (organization_id, last_message_at DESC, id DESC)
        WHERE last_message_at IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE INDEX conversations_seeker_recent_idx
        ON conversations (seeker_user_id, last_message_at DESC, id DESC)
        WHERE last_message_at IS NOT NULL
    `);

    /* ------------------------------------------------------------ sequence */
    await queryRunner.query(`ALTER TABLE conversation_messages ADD COLUMN sequence integer`);
    await queryRunner.query(
      `ALTER TABLE conversation_messages DISABLE TRIGGER conversation_messages_append_only`,
    );
    await queryRunner.query(`
      UPDATE conversation_messages m
         SET sequence = numbered.sequence
        FROM (
          SELECT id, row_number() OVER (PARTITION BY conversation_id ORDER BY sent_at, id) AS sequence
            FROM conversation_messages
        ) numbered
       WHERE numbered.id = m.id
    `);
    await queryRunner.query(
      `ALTER TABLE conversation_messages ENABLE TRIGGER conversation_messages_append_only`,
    );
    await queryRunner.query(`
      ALTER TABLE conversation_messages
        ALTER COLUMN sequence SET NOT NULL,
        ADD CONSTRAINT conversation_messages_sequence_positive CHECK (sequence >= 1),
        ADD CONSTRAINT conversation_messages_one_per_sequence UNIQUE (conversation_id, sequence)
    `);

    await queryRunner.query(
      `ALTER TABLE conversation_read_markers ADD COLUMN last_read_sequence integer`,
    );
    await queryRunner.query(`
      UPDATE conversation_read_markers r
         SET last_read_sequence = m.sequence
        FROM conversation_messages m
       WHERE m.id = r.last_read_message_id
    `);
    await queryRunner.query(`
      ALTER TABLE conversation_read_markers
        ALTER COLUMN last_read_sequence SET NOT NULL,
        ADD CONSTRAINT conversation_read_markers_sequence_positive CHECK (last_read_sequence >= 1)
    `);

    /* ----------------------------------------------------------- shortlist */
    await queryRunner.query(`
      CREATE TABLE saved_listings (
        id          uuid         PRIMARY KEY,
        user_id     uuid         NOT NULL REFERENCES users (id),
        listing_id  uuid         NOT NULL REFERENCES listings (id),
        created_at  timestamptz  NOT NULL,
        CONSTRAINT saved_listings_once UNIQUE (user_id, listing_id)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX saved_listings_listing_idx ON saved_listings (listing_id)`,
    );
    await queryRunner.query(`
      CREATE INDEX saved_listings_user_recent_idx
        ON saved_listings (user_id, created_at DESC, id DESC)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE saved_listings`);
    await queryRunner.query(`ALTER TABLE conversation_read_markers DROP COLUMN last_read_sequence`);
    await queryRunner.query(`ALTER TABLE conversation_messages DROP COLUMN sequence`);
    await queryRunner.query(`DROP INDEX conversations_seeker_recent_idx`);
    await queryRunner.query(`DROP INDEX conversations_organization_recent_idx`);
    await queryRunner.query(`ALTER TABLE conversations DROP CONSTRAINT conversations_one_context`);
    await queryRunner.query(`ALTER TABLE conversations DROP COLUMN booking_id`);
    // Refused while a conversation about a booking exists: it is never
    // deleted, and the schema before this one has nowhere to keep it.
    await queryRunner.query(`ALTER TABLE conversations ALTER COLUMN lead_id SET NOT NULL`);
  }
}
