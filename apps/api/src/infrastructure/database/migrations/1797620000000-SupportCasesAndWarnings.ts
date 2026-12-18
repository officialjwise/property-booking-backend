import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Support cases and warnings. ADM-019, ADM-022 to ADM-024.
 *
 * `support_cases` and `support_case_entries` (ADM-024). A case carries a
 * subject, a requester, a category, a state and an assignee, and its history
 * is its entries, which are never edited or removed (`_append_only`). The
 * database holds:
 * - `_resolved`: a resolved case says when, and only a resolved one does;
 * - `_one_open_appeal`: a warning has one open appeal at a time;
 * - `_entry_shape`: a message or a note has words and no event; an event has
 *   an event and no words.
 *
 * `account_warnings` (ADM-019, ADM-023). A warning is the lightest
 * enforcement action: a record with a reason code, and nothing restricted. It
 * is withdrawn by a row's columns, never deleted, so the record keeps both.
 * - `_not_own`: nobody warns themselves, and nobody withdraws their own;
 * - `_withdrawn`: a withdrawal says who, when and why, or nothing does.
 */
export class SupportCasesAndWarnings1797620000000 implements MigrationInterface {
  name = 'SupportCasesAndWarnings1797620000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE account_warnings (
        id                 uuid        PRIMARY KEY,
        user_id            uuid        NOT NULL REFERENCES users (id),
        reason_code        text        NOT NULL,
        reason             text        NOT NULL,
        issued_by          uuid        NOT NULL REFERENCES users (id),
        issued_at          timestamptz NOT NULL,
        withdrawn_by       uuid        NULL REFERENCES users (id),
        withdrawn_at       timestamptz NULL,
        withdrawal_reason  text        NULL,
        CONSTRAINT account_warnings_reason_code_valid
          CHECK (reason_code IN (
            'fraud', 'illegal_content', 'personal_data', 'misleading', 'offensive', 'spam', 'other'
          )),
        CONSTRAINT account_warnings_reason_length
          CHECK (char_length(btrim(reason)) BETWEEN 3 AND 500),
        CONSTRAINT account_warnings_not_own
          CHECK (issued_by <> user_id AND (withdrawn_by IS NULL OR withdrawn_by <> user_id)),
        CONSTRAINT account_warnings_withdrawn
          CHECK (
            (withdrawn_at IS NULL) = (withdrawn_by IS NULL)
            AND (withdrawn_at IS NULL) = (withdrawal_reason IS NULL)
            AND (withdrawn_at IS NULL OR withdrawn_at >= issued_at)
            AND (withdrawal_reason IS NULL
                 OR char_length(btrim(withdrawal_reason)) BETWEEN 3 AND 500)
          )
      )
    `);
    await queryRunner.query(
      `CREATE INDEX account_warnings_user_idx ON account_warnings (user_id, issued_at DESC, id DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX account_warnings_issued_by_idx ON account_warnings (issued_by)`,
    );
    await queryRunner.query(
      `CREATE INDEX account_warnings_withdrawn_by_idx ON account_warnings (withdrawn_by) WHERE withdrawn_by IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX account_warnings_issued_idx ON account_warnings (issued_at DESC, id DESC)`,
    );

    await queryRunner.query(`
      CREATE TABLE support_cases (
        id                uuid        PRIMARY KEY,
        requester_id      uuid        NOT NULL REFERENCES users (id),
        category          text        NOT NULL,
        subject_type      text        NOT NULL,
        subject_id        uuid        NOT NULL,
        title             text        NOT NULL,
        state             text        NOT NULL DEFAULT 'open',
        assignee_id       uuid        NULL REFERENCES users (id),
        created_at        timestamptz NOT NULL,
        last_activity_at  timestamptz NOT NULL,
        resolved_at       timestamptz NULL,
        CONSTRAINT support_cases_category_valid
          CHECK (category IN (
            'account', 'booking', 'listing', 'billing', 'safety', 'appeal', 'other'
          )),
        CONSTRAINT support_cases_subject_type_valid
          CHECK (subject_type IN ('account', 'organization', 'booking', 'warning')),
        CONSTRAINT support_cases_appeal_names_warning
          CHECK ((category = 'appeal') = (subject_type = 'warning')),
        CONSTRAINT support_cases_state_valid
          CHECK (state IN ('open', 'waiting_on_requester', 'resolved')),
        CONSTRAINT support_cases_title_length
          CHECK (char_length(btrim(title)) BETWEEN 3 AND 200),
        CONSTRAINT support_cases_not_own
          CHECK (assignee_id IS NULL OR assignee_id <> requester_id),
        CONSTRAINT support_cases_resolved
          CHECK ((state = 'resolved') = (resolved_at IS NOT NULL)),
        CONSTRAINT support_cases_activity
          CHECK (last_activity_at >= created_at)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX support_cases_requester_idx ON support_cases (requester_id, created_at DESC, id DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX support_cases_assignee_idx ON support_cases (assignee_id) WHERE assignee_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX support_cases_queue_idx ON support_cases (state, created_at, id)`,
    );
    await queryRunner.query(
      `CREATE INDEX support_cases_subject_idx ON support_cases (subject_type, subject_id)`,
    );
    await queryRunner.query(`
      CREATE UNIQUE INDEX support_cases_one_open_appeal ON support_cases (subject_id)
        WHERE category = 'appeal' AND state <> 'resolved'
    `);

    await queryRunner.query(`
      CREATE TABLE support_case_entries (
        id          uuid        PRIMARY KEY,
        case_id     uuid        NOT NULL REFERENCES support_cases (id),
        author_id   uuid        NOT NULL REFERENCES users (id),
        from_staff  boolean     NOT NULL,
        kind        text        NOT NULL,
        body        text        NULL,
        event       text        NULL,
        details     jsonb       NOT NULL DEFAULT '{}'::jsonb,
        created_at  timestamptz NOT NULL,
        CONSTRAINT support_case_entries_kind_valid
          CHECK (kind IN ('message', 'note', 'event')),
        CONSTRAINT support_case_entries_event_valid
          CHECK (event IS NULL OR event IN ('state_changed', 'assigned', 'unassigned')),
        CONSTRAINT support_case_entries_entry_shape
          CHECK (
            CASE kind
              WHEN 'event' THEN event IS NOT NULL AND body IS NULL
              ELSE event IS NULL AND body IS NOT NULL
                   AND char_length(btrim(body)) BETWEEN 1 AND 5000
            END
          ),
        CONSTRAINT support_case_entries_notes_are_staff
          CHECK (kind <> 'note' OR from_staff)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX support_case_entries_case_idx ON support_case_entries (case_id, created_at, id)`,
    );
    await queryRunner.query(
      `CREATE INDEX support_case_entries_author_idx ON support_case_entries (author_id)`,
    );
    await queryRunner.query(`
      CREATE TRIGGER support_case_entries_append_only BEFORE UPDATE OR DELETE ON support_case_entries
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS support_case_entries`);
    await queryRunner.query(`DROP TABLE IF EXISTS support_cases`);
    await queryRunner.query(`DROP TABLE IF EXISTS account_warnings`);
  }
}
