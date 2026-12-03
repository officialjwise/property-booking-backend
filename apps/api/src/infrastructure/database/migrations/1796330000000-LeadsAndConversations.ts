import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Enquiries, leads, conversations, offers and contact disclosure.
 * Satisfies: LEAD-001 to LEAD-026, MSG-001 to MSG-011.
 *
 * Nothing here reserves anything (LEAD-005): no table, column or constraint
 * speaks of a reservation, because an enquiry and an offer set nothing aside.
 *
 * The rules that matter live in the schema: one open lead per person per
 * listing (LEAD-004), a reason on every lost lead (LEAD-007), a counter-offer
 * chain that cannot fork (LEAD-017), an accepted offer that always names the
 * notice it was accepted under (LEAD-018), and history, messages and
 * disclosures that cannot be changed once written (LEAD-024, MSG-003).
 */
export class LeadsAndConversations1796330000000 implements MigrationInterface {
  name = 'LeadsAndConversations1796330000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    /* ------------------------------------------------------- lead_settings */
    await queryRunner.query(`
      CREATE TABLE lead_settings (
        organization_id           uuid         PRIMARY KEY REFERENCES organizations (id),
        routing_mode              text         NOT NULL,
        first_response_minutes    integer      NOT NULL,
        round_robin_last_user_id  uuid         REFERENCES users (id),
        updated_at                timestamptz  NOT NULL,
        updated_by                uuid         REFERENCES users (id),
        CONSTRAINT lead_settings_routing_mode_valid
          CHECK (routing_mode IN ('manual', 'listing_agent', 'round_robin')),
        CONSTRAINT lead_settings_first_response_bounded
          CHECK (first_response_minutes BETWEEN 5 AND 10080)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX lead_settings_round_robin_idx ON lead_settings (round_robin_last_user_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX lead_settings_updated_by_idx ON lead_settings (updated_by)`,
    );

    /* --------------------------------------------------------------- leads */
    await queryRunner.query(`
      CREATE TABLE leads (
        id                     uuid         PRIMARY KEY,
        organization_id        uuid         NOT NULL REFERENCES organizations (id),
        listing_id             uuid         NOT NULL REFERENCES listings (id),
        seeker_user_id         uuid         NOT NULL REFERENCES users (id),
        intent                 text         NOT NULL,
        status                 text         NOT NULL,
        lost_reason            text,
        assignee_user_id       uuid         REFERENCES users (id),
        channel                text         NOT NULL,
        referral_code          text,
        enquiry_count          integer      NOT NULL,
        first_enquired_at      timestamptz  NOT NULL,
        last_enquired_at       timestamptz  NOT NULL,
        first_response_due_at  timestamptz  NOT NULL,
        first_responded_at     timestamptz,
        escalated_at           timestamptz,
        created_at             timestamptz  NOT NULL,
        updated_at             timestamptz  NOT NULL,
        version                integer      NOT NULL,
        CONSTRAINT leads_intent_takes_enquiries
          CHECK (intent IN ('sale', 'long_term_rent', 'commercial_lease')),
        CONSTRAINT leads_status_valid CHECK (status IN (
          'new', 'assigned', 'contacted', 'qualified', 'viewing_arranged',
          'offer_in_progress', 'won', 'lost', 'archived'
        )),
        CONSTRAINT leads_lost_has_reason CHECK (status <> 'lost' OR lost_reason IS NOT NULL),
        CONSTRAINT leads_lost_reason_valid CHECK (lost_reason IS NULL OR lost_reason IN (
          'no_response', 'not_interested', 'price_mismatch', 'chose_another_property',
          'listing_unavailable', 'duplicate', 'spam', 'other'
        )),
        CONSTRAINT leads_assigned_has_assignee
          CHECK (status <> 'assigned' OR assignee_user_id IS NOT NULL),
        CONSTRAINT leads_channel_valid CHECK (channel IN ('web', 'app', 'partner')),
        CONSTRAINT leads_referral_code_bounded
          CHECK (referral_code IS NULL OR char_length(referral_code) BETWEEN 1 AND 64),
        CONSTRAINT leads_enquiry_count_positive CHECK (enquiry_count >= 1),
        CONSTRAINT leads_enquiry_times_ordered CHECK (last_enquired_at >= first_enquired_at),
        CONSTRAINT leads_version_positive CHECK (version >= 1)
      )
    `);
    // LEAD-004: one open lead per person per listing. A second enquiry joins it.
    await queryRunner.query(`
      CREATE UNIQUE INDEX leads_one_open_per_seeker_listing ON leads (seeker_user_id, listing_id)
        WHERE status NOT IN ('won', 'lost', 'archived')
    `);
    await queryRunner.query(
      `CREATE INDEX leads_organization_idx ON leads (organization_id, created_at, id)`,
    );
    await queryRunner.query(`CREATE INDEX leads_listing_idx ON leads (listing_id)`);
    await queryRunner.query(
      `CREATE INDEX leads_seeker_idx ON leads (seeker_user_id, last_enquired_at)`,
    );
    await queryRunner.query(`CREATE INDEX leads_assignee_idx ON leads (assignee_user_id)`);
    await queryRunner.query(`
      CREATE INDEX leads_first_response_due_idx ON leads (first_response_due_at)
        WHERE first_responded_at IS NULL AND escalated_at IS NULL
    `);
    await queryRunner.query(`
      CREATE TRIGGER leads_never_deleted BEFORE DELETE ON leads
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    /* ------------------------------------------------------- conversations */
    await queryRunner.query(`
      CREATE TABLE conversations (
        id               uuid         PRIMARY KEY,
        organization_id  uuid         NOT NULL REFERENCES organizations (id),
        lead_id          uuid         NOT NULL REFERENCES leads (id),
        listing_id       uuid         NOT NULL REFERENCES listings (id),
        seeker_user_id   uuid         NOT NULL REFERENCES users (id),
        message_count    integer      NOT NULL DEFAULT 0,
        last_message_at  timestamptz,
        created_at       timestamptz  NOT NULL,
        CONSTRAINT conversations_one_per_lead UNIQUE (lead_id),
        CONSTRAINT conversations_message_count_valid CHECK (message_count >= 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX conversations_organization_idx ON conversations (organization_id)`,
    );
    await queryRunner.query(`CREATE INDEX conversations_listing_idx ON conversations (listing_id)`);
    await queryRunner.query(
      `CREATE INDEX conversations_seeker_idx ON conversations (seeker_user_id)`,
    );
    await queryRunner.query(`
      CREATE TRIGGER conversations_never_deleted BEFORE DELETE ON conversations
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    await queryRunner.query(`
      CREATE TABLE conversation_messages (
        id                uuid         PRIMARY KEY,
        organization_id   uuid         NOT NULL REFERENCES organizations (id),
        conversation_id   uuid         NOT NULL REFERENCES conversations (id),
        author_user_id    uuid         NOT NULL REFERENCES users (id),
        side              text         NOT NULL,
        body              text         NOT NULL,
        contact_detected  boolean      NOT NULL,
        sent_at           timestamptz  NOT NULL,
        CONSTRAINT conversation_messages_side_valid CHECK (side IN ('seeker', 'organization')),
        CONSTRAINT conversation_messages_body_bounded CHECK (char_length(body) BETWEEN 1 AND 4000)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX conversation_messages_conversation_idx
        ON conversation_messages (conversation_id, sent_at, id)
    `);
    await queryRunner.query(
      `CREATE INDEX conversation_messages_organization_idx ON conversation_messages (organization_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX conversation_messages_author_idx ON conversation_messages (author_user_id)`,
    );
    // MSG-003: a message is never edited or deleted once sent.
    await queryRunner.query(`
      CREATE TRIGGER conversation_messages_append_only BEFORE UPDATE OR DELETE ON conversation_messages
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    await queryRunner.query(`
      CREATE TABLE conversation_read_markers (
        conversation_id       uuid         NOT NULL REFERENCES conversations (id),
        user_id               uuid         NOT NULL REFERENCES users (id),
        organization_id       uuid         NOT NULL REFERENCES organizations (id),
        last_read_message_id  uuid         NOT NULL REFERENCES conversation_messages (id),
        last_read_sent_at     timestamptz  NOT NULL,
        updated_at            timestamptz  NOT NULL,
        PRIMARY KEY (conversation_id, user_id)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX conversation_read_markers_user_idx ON conversation_read_markers (user_id)`,
    );
    await queryRunner.query(`
      CREATE INDEX conversation_read_markers_organization_idx
        ON conversation_read_markers (organization_id)
    `);
    await queryRunner.query(`
      CREATE INDEX conversation_read_markers_message_idx
        ON conversation_read_markers (last_read_message_id)
    `);

    /* ----------------------------------------------------------- enquiries */
    await queryRunner.query(`
      CREATE TABLE enquiries (
        id                uuid         PRIMARY KEY,
        organization_id   uuid         NOT NULL REFERENCES organizations (id),
        lead_id           uuid         NOT NULL REFERENCES leads (id),
        listing_id        uuid         NOT NULL REFERENCES listings (id),
        listing_version   integer      NOT NULL,
        seeker_user_id    uuid         NOT NULL REFERENCES users (id),
        channel           text         NOT NULL,
        referral_code     text,
        message           text         NOT NULL,
        contact_detected  boolean      NOT NULL,
        created_at        timestamptz  NOT NULL,
        CONSTRAINT enquiries_listing_version_positive CHECK (listing_version >= 1),
        CONSTRAINT enquiries_channel_valid CHECK (channel IN ('web', 'app', 'partner')),
        CONSTRAINT enquiries_referral_code_bounded
          CHECK (referral_code IS NULL OR char_length(referral_code) BETWEEN 1 AND 64),
        CONSTRAINT enquiries_message_bounded CHECK (char_length(message) BETWEEN 1 AND 4000)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX enquiries_lead_idx ON enquiries (lead_id, created_at, id)`,
    );
    await queryRunner.query(
      `CREATE INDEX enquiries_organization_idx ON enquiries (organization_id, created_at)`,
    );
    await queryRunner.query(`CREATE INDEX enquiries_listing_idx ON enquiries (listing_id)`);
    await queryRunner.query(`CREATE INDEX enquiries_seeker_idx ON enquiries (seeker_user_id)`);
    await queryRunner.query(`
      CREATE TRIGGER enquiries_append_only BEFORE UPDATE OR DELETE ON enquiries
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    /* --------------------------------------------------------- lead_events */
    await queryRunner.query(`
      CREATE TABLE lead_events (
        id                uuid         PRIMARY KEY,
        organization_id   uuid         NOT NULL REFERENCES organizations (id),
        lead_id           uuid         NOT NULL REFERENCES leads (id),
        type              text         NOT NULL,
        from_status       text,
        to_status         text,
        lost_reason       text,
        assignee_user_id  uuid         REFERENCES users (id),
        actor_user_id     uuid         REFERENCES users (id),
        occurred_at       timestamptz  NOT NULL,
        CONSTRAINT lead_events_type_valid CHECK (type IN (
          'created', 'enquiry_added', 'assigned', 'status_changed', 'first_response', 'escalated',
          'unassigned'
        )),
        CONSTRAINT lead_events_status_change_complete
          CHECK (type <> 'status_changed' OR (from_status IS NOT NULL AND to_status IS NOT NULL)),
        CONSTRAINT lead_events_assignment_names_assignee
          CHECK (type NOT IN ('assigned', 'unassigned') OR assignee_user_id IS NOT NULL)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX lead_events_lead_idx ON lead_events (lead_id, occurred_at, id)`,
    );
    await queryRunner.query(
      `CREATE INDEX lead_events_organization_idx ON lead_events (organization_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX lead_events_assignee_idx ON lead_events (assignee_user_id)`,
    );
    await queryRunner.query(`CREATE INDEX lead_events_actor_idx ON lead_events (actor_user_id)`);
    await queryRunner.query(`
      CREATE TRIGGER lead_events_append_only BEFORE UPDATE OR DELETE ON lead_events
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    /* -------------------------------------------- offer_acceptance_notices */
    await queryRunner.query(`
      CREATE TABLE offer_acceptance_notices (
        version         text         PRIMARY KEY,
        text            text         NOT NULL,
        is_placeholder  boolean      NOT NULL,
        created_at      timestamptz  NOT NULL,
        created_by      uuid         REFERENCES users (id),
        CONSTRAINT offer_acceptance_notices_version_format
          CHECK (version ~ '^[A-Za-z0-9][A-Za-z0-9.-]{0,63}$'),
        CONSTRAINT offer_acceptance_notices_text_bounded
          CHECK (char_length(text) BETWEEN 20 AND 4000)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX offer_acceptance_notices_created_by_idx ON offer_acceptance_notices (created_by)`,
    );
    // A version's words never change: new words are a new version (LEAD-018).
    await queryRunner.query(`
      CREATE TRIGGER offer_acceptance_notices_append_only
        BEFORE UPDATE OR DELETE ON offer_acceptance_notices
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);
    // The placeholder, clearly marked. It must not reach a real user: the
    // environment schema refuses a placeholder version in production.
    await queryRunner.query(`
      INSERT INTO offer_acceptance_notices (version, text, is_placeholder, created_at)
      VALUES (
        'placeholder-2026-12',
        '[PLACEHOLDER WORDING: NOT REVIEWED BY COUNSEL. DO NOT SHOW TO A REAL USER.] '
          || 'Accepting this offer begins a process. It remains subject to contract, due '
          || 'diligence and legal completion, and nothing is final until those are complete. '
          || 'This platform does not give legal advice; take independent legal advice before '
          || 'committing to anything.',
        true,
        now()
      )
    `);

    /* -------------------------------------------------------------- offers */
    await queryRunner.query(`
      CREATE TABLE offers (
        id                         uuid         PRIMARY KEY,
        organization_id            uuid         NOT NULL REFERENCES organizations (id),
        owner_organization_id      uuid         NOT NULL REFERENCES organizations (id),
        listing_id                 uuid         NOT NULL REFERENCES listings (id),
        lead_id                    uuid         NOT NULL REFERENCES leads (id),
        offeror_user_id            uuid         NOT NULL REFERENCES users (id),
        made_by                    text         NOT NULL,
        made_by_user_id            uuid         NOT NULL REFERENCES users (id),
        amount_minor               bigint       NOT NULL,
        currency                   text         NOT NULL,
        conditions                 text,
        expires_at                 timestamptz  NOT NULL,
        status                     text         NOT NULL,
        previous_offer_id          uuid         REFERENCES offers (id),
        responded_at               timestamptz,
        responded_by               uuid         REFERENCES users (id),
        acceptance_notice_version  text         REFERENCES offer_acceptance_notices (version),
        created_at                 timestamptz  NOT NULL,
        updated_at                 timestamptz  NOT NULL,
        CONSTRAINT offers_made_by_valid CHECK (made_by IN ('offeror', 'organization')),
        CONSTRAINT offers_amount_positive CHECK (amount_minor > 0),
        CONSTRAINT offers_currency_iso CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT offers_conditions_bounded
          CHECK (conditions IS NULL OR char_length(conditions) BETWEEN 1 AND 4000),
        CONSTRAINT offers_expiry_after_creation CHECK (expires_at > created_at),
        CONSTRAINT offers_status_valid CHECK (status IN (
          'submitted', 'under_consideration', 'countered', 'accepted', 'declined', 'withdrawn', 'lapsed'
        )),
        CONSTRAINT offers_accepted_names_notice
          CHECK ((status = 'accepted') = (acceptance_notice_version IS NOT NULL)),
        CONSTRAINT offers_response_recorded CHECK (
          status IN ('submitted', 'under_consideration', 'lapsed')
          OR (responded_at IS NOT NULL AND responded_by IS NOT NULL)
        ),
        CONSTRAINT offers_not_own_predecessor CHECK (previous_offer_id IS NULL OR previous_offer_id <> id)
      )
    `);
    // LEAD-017: a counter answers exactly one offer, and an offer is answered at most once.
    await queryRunner.query(`
      CREATE UNIQUE INDEX offers_countered_once ON offers (previous_offer_id)
        WHERE previous_offer_id IS NOT NULL
    `);
    await queryRunner.query(
      `CREATE INDEX offers_organization_idx ON offers (organization_id, created_at, id)`,
    );
    await queryRunner.query(
      `CREATE INDEX offers_owner_organization_idx ON offers (owner_organization_id)`,
    );
    await queryRunner.query(`CREATE INDEX offers_listing_idx ON offers (listing_id)`);
    await queryRunner.query(`CREATE INDEX offers_lead_idx ON offers (lead_id)`);
    await queryRunner.query(
      `CREATE INDEX offers_offeror_idx ON offers (offeror_user_id, created_at, id)`,
    );
    await queryRunner.query(`CREATE INDEX offers_made_by_user_idx ON offers (made_by_user_id)`);
    await queryRunner.query(`CREATE INDEX offers_responded_by_idx ON offers (responded_by)`);
    await queryRunner.query(
      `CREATE INDEX offers_notice_version_idx ON offers (acceptance_notice_version)`,
    );
    await queryRunner.query(`
      CREATE INDEX offers_open_expiry_idx ON offers (expires_at)
        WHERE status IN ('submitted', 'under_consideration')
    `);
    await queryRunner.query(`
      CREATE TRIGGER offers_never_deleted BEFORE DELETE ON offers
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    /* ------------------------------------------------- contact_disclosures */
    await queryRunner.query(`
      CREATE TABLE contact_disclosures (
        id                  uuid         PRIMARY KEY,
        organization_id     uuid         NOT NULL REFERENCES organizations (id),
        listing_id          uuid         NOT NULL REFERENCES listings (id),
        recipient_user_id   uuid         NOT NULL REFERENCES users (id),
        disclosed_user_id   uuid         NOT NULL REFERENCES users (id),
        disclosure_point    text         NOT NULL,
        disclosed_at        timestamptz  NOT NULL,
        CONSTRAINT contact_disclosures_point_valid
          CHECK (disclosure_point IN ('after_enquiry', 'on_request'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX contact_disclosures_listing_idx ON contact_disclosures (listing_id, disclosed_at)
    `);
    await queryRunner.query(
      `CREATE INDEX contact_disclosures_organization_idx ON contact_disclosures (organization_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX contact_disclosures_recipient_idx ON contact_disclosures (recipient_user_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX contact_disclosures_disclosed_idx ON contact_disclosures (disclosed_user_id)`,
    );
    // LEAD-024: the record of who was given whose details cannot be changed.
    await queryRunner.query(`
      CREATE TRIGGER contact_disclosures_append_only BEFORE UPDATE OR DELETE ON contact_disclosures
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation()
    `);

    // LEAD-012: an unanswered lead past its first-response target is
    // escalated to the organization's administrators as a notice.
    await queryRunner.query(
      `ALTER TABLE organization_notices DROP CONSTRAINT organization_notices_kind_valid`,
    );
    await queryRunner.query(`
      ALTER TABLE organization_notices ADD CONSTRAINT organization_notices_kind_valid
        CHECK (kind IN ('organization_status_changed', 'mandate_revoked', 'mandate_expired',
                        'verification_expired', 'content_taken_down', 'moderation_appeal_decided',
                        'listing_withdrawn', 'listing_expiring', 'listing_expired',
                        'listing_review_decided', 'lead_first_response_overdue'))
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Notices are append-only, so an escalation notice stays; the narrower
    // check is restored for new rows only.
    await queryRunner.query(
      `ALTER TABLE organization_notices DROP CONSTRAINT organization_notices_kind_valid`,
    );
    await queryRunner.query(`
      ALTER TABLE organization_notices ADD CONSTRAINT organization_notices_kind_valid
        CHECK (kind IN ('organization_status_changed', 'mandate_revoked', 'mandate_expired',
                        'verification_expired', 'content_taken_down', 'moderation_appeal_decided',
                        'listing_withdrawn', 'listing_expiring', 'listing_expired',
                        'listing_review_decided'))
        NOT VALID
    `);
    await queryRunner.query(`DROP TABLE IF EXISTS contact_disclosures`);
    await queryRunner.query(`DROP TABLE IF EXISTS offers`);
    await queryRunner.query(`DROP TABLE IF EXISTS offer_acceptance_notices`);
    await queryRunner.query(`DROP TABLE IF EXISTS lead_events`);
    await queryRunner.query(`DROP TABLE IF EXISTS enquiries`);
    await queryRunner.query(`DROP TABLE IF EXISTS conversation_read_markers`);
    await queryRunner.query(`DROP TABLE IF EXISTS conversation_messages`);
    await queryRunner.query(`DROP TABLE IF EXISTS conversations`);
    await queryRunner.query(`DROP TABLE IF EXISTS leads`);
    await queryRunner.query(`DROP TABLE IF EXISTS lead_settings`);
  }
}
