import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Identity: accounts, credentials, platform roles, sessions, one-time tokens,
 * sign-in attempts and consent records.
 *
 * Satisfies: ACC-001 to ACC-008, ACC-011 to ACC-024, ACC-032 to ACC-034,
 * ADM-001, PLT-002.
 *
 * Every rule the application relies on is also a constraint here, so a bug in
 * a use-case, a hand-written fix in production or a second version of the code
 * during a rolling deploy cannot break it.
 */
export class IdentityAccountsAndSessions1796210469806 implements MigrationInterface {
  name = 'IdentityAccountsAndSessions1796210469806';

  public async up(queryRunner: QueryRunner): Promise<void> {
    /* ---------------------------------------------------------------- users */

    // One account is one person. Roles and memberships hang off it rather than
    // creating separate account types. A pending account has reserved its
    // address and nothing else: no password, no profile, no consent, because
    // those are set by whoever proves they control the inbox.
    await queryRunner.query(`
      CREATE TABLE users (
        id                        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        status                    text        NOT NULL DEFAULT 'pending_verification',
        email                     text        NULL,
        email_normalized          text        NULL,
        email_verified_at         timestamptz NULL,
        display_name              text        NULL,
        phone                     text        NULL,
        locale                    text        NOT NULL,
        time_zone                 text        NOT NULL,
        accepted_terms_version    text        NULL,
        accepted_terms_at         timestamptz NULL,
        accepted_privacy_version  text        NULL,
        accepted_privacy_at       timestamptz NULL,
        created_at                timestamptz NOT NULL DEFAULT now(),
        updated_at                timestamptz NOT NULL DEFAULT now(),
        suspended_at              timestamptz NULL,
        closed_at                 timestamptz NULL,
        CONSTRAINT users_status_valid
          CHECK (status IN ('pending_verification', 'active', 'suspended', 'closed')),
        CONSTRAINT users_email_present_unless_closed
          CHECK (status = 'closed' OR (email IS NOT NULL AND email_normalized IS NOT NULL)),
        CONSTRAINT users_email_normalized_lowercase
          CHECK (email_normalized IS NULL OR email_normalized = lower(email_normalized)),
        CONSTRAINT users_verified_account_complete
          CHECK (status NOT IN ('active', 'suspended') OR (
            email_verified_at IS NOT NULL AND display_name IS NOT NULL
            AND accepted_terms_version IS NOT NULL AND accepted_terms_at IS NOT NULL
            AND accepted_privacy_version IS NOT NULL AND accepted_privacy_at IS NOT NULL)),
        CONSTRAINT users_suspension_timestamped
          CHECK (status <> 'suspended' OR suspended_at IS NOT NULL),
        -- ACC-036: a closed account holds no contact detail. The database
        -- refuses a "closed" row that still names the person.
        CONSTRAINT users_closed_is_anonymised
          CHECK (status <> 'closed' OR (closed_at IS NOT NULL AND email IS NULL
            AND email_normalized IS NULL AND phone IS NULL AND display_name IS NULL)),
        CONSTRAINT users_display_name_length
          CHECK (display_name IS NULL OR char_length(display_name) BETWEEN 1 AND 100),
        CONSTRAINT users_phone_e164
          CHECK (phone IS NULL OR phone ~ '^\\+[1-9][0-9]{6,14}$')
      );
    `);

    // ACC-003. Case-insensitive uniqueness, freed when an account is closed and
    // anonymised so the person can register again later.
    await queryRunner.query(`
      CREATE UNIQUE INDEX users_email_normalized_uniq
        ON users (email_normalized) WHERE email_normalized IS NOT NULL;
    `);

    /* ----------------------------------------------------- user_credentials */

    await queryRunner.query(`
      CREATE TABLE user_credentials (
        user_id              uuid        PRIMARY KEY REFERENCES users (id),
        password_hash        text        NOT NULL,
        password_changed_at  timestamptz NOT NULL,
        created_at           timestamptz NOT NULL DEFAULT now(),
        updated_at           timestamptz NOT NULL DEFAULT now(),
        -- ACC-012: the stored hash is a self-describing PHC string, so the
        -- algorithm and its parameters can change without a forced reset.
        CONSTRAINT user_credentials_hash_self_describing
          CHECK (password_hash ~ '^\\$(argon2id|scrypt)\\$')
      );
    `);

    /* -------------------------------------------------- user_platform_roles */

    await queryRunner.query(`
      CREATE TABLE user_platform_roles (
        user_id     uuid        NOT NULL REFERENCES users (id),
        role        text        NOT NULL,
        granted_at  timestamptz NOT NULL,
        granted_by  uuid        NULL REFERENCES users (id),
        PRIMARY KEY (user_id, role),
        CONSTRAINT user_platform_roles_role_valid
          CHECK (role IN ('platform_administrator', 'verification_officer', 'moderator',
                          'finance_operator', 'support_agent', 'analyst')),
        CONSTRAINT user_platform_roles_not_self_granted
          CHECK (granted_by IS NULL OR granted_by <> user_id)
      );
    `);
    // The primary key's leading column already indexes user_id.
    await queryRunner.query(`
      CREATE INDEX user_platform_roles_granted_by_idx
        ON user_platform_roles (granted_by) WHERE granted_by IS NOT NULL;
    `);

    /* --------------------------------------------------------------- sessions */

    // One row per sign-in, which is the refresh-token family. The current
    // refresh token is a MAC over (id, refresh_generation), so nothing secret
    // is stored here and a used token is recognisable by its lower generation.
    await queryRunner.query(`
      CREATE TABLE sessions (
        id                      uuid        PRIMARY KEY,
        user_id                 uuid        NOT NULL REFERENCES users (id),
        status                  text        NOT NULL DEFAULT 'active',
        assurance_level         text        NOT NULL,
        authentication_methods  text[]      NOT NULL,
        authenticated_at        timestamptz NOT NULL,
        step_up_at              timestamptz NULL,
        refresh_generation      integer     NOT NULL DEFAULT 0,
        last_refreshed_at       timestamptz NULL,
        created_at              timestamptz NOT NULL,
        expires_at              timestamptz NOT NULL,
        revoked_at              timestamptz NULL,
        revocation_reason       text        NULL,
        user_agent              text        NULL,
        source_address          inet        NULL,
        CONSTRAINT sessions_status_valid CHECK (status IN ('active', 'revoked')),
        CONSTRAINT sessions_assurance_level_valid CHECK (assurance_level IN ('aal1', 'aal2')),
        CONSTRAINT sessions_methods_valid
          CHECK (cardinality(authentication_methods) > 0
            AND authentication_methods <@ ARRAY['password', 'totp', 'recovery_code']::text[]),
        -- A session claiming multi-factor assurance must name a second factor.
        CONSTRAINT sessions_aal2_is_multi_factor
          CHECK (assurance_level = 'aal1'
            OR authentication_methods && ARRAY['totp', 'recovery_code']::text[]),
        CONSTRAINT sessions_revocation_consistent
          CHECK ((status = 'revoked') = (revoked_at IS NOT NULL)
            AND (revoked_at IS NULL) = (revocation_reason IS NULL)),
        CONSTRAINT sessions_revocation_reason_valid
          CHECK (revocation_reason IS NULL OR revocation_reason IN (
            'logout', 'revoked_by_user', 'password_changed', 'password_reset', 'mfa_changed',
            'refresh_token_reuse', 'account_suspended', 'account_closed')),
        CONSTRAINT sessions_generation_non_negative CHECK (refresh_generation >= 0),
        CONSTRAINT sessions_expiry_after_creation CHECK (expires_at > created_at),
        CONSTRAINT sessions_user_agent_length
          CHECK (user_agent IS NULL OR char_length(user_agent) <= 512)
      );
    `);
    // Listing a person's sessions newest first, and the user_id foreign key.
    await queryRunner.query(`
      CREATE INDEX sessions_user_created_idx ON sessions (user_id, created_at DESC, id DESC);
    `);
    // Revoking every live session of a person: on suspension, closure and a
    // credential change.
    await queryRunner.query(`
      CREATE INDEX sessions_user_active_idx ON sessions (user_id) WHERE status = 'active';
    `);

    /* ---------------------------------------------------- verification_tokens */

    // Email verification, password reset and the sign-in MFA challenge. Only a
    // digest is stored; the token itself exists in an email or a response body.
    await queryRunner.query(`
      CREATE TABLE verification_tokens (
        id               uuid        PRIMARY KEY,
        user_id          uuid        NOT NULL REFERENCES users (id),
        purpose          text        NOT NULL,
        token_digest     text        NOT NULL,
        created_at       timestamptz NOT NULL,
        expires_at       timestamptz NOT NULL,
        consumed_at      timestamptz NULL,
        invalidated_at   timestamptz NULL,
        failed_attempts  integer     NOT NULL DEFAULT 0,
        CONSTRAINT verification_tokens_purpose_valid
          CHECK (purpose IN ('email_verification', 'password_reset', 'mfa_challenge')),
        -- ACC-006: never valid for longer than fifteen minutes, whatever the
        -- application asks for.
        CONSTRAINT verification_tokens_lifetime_bounded
          CHECK (expires_at > created_at AND expires_at <= created_at + interval '15 minutes'),
        CONSTRAINT verification_tokens_single_outcome
          CHECK (consumed_at IS NULL OR invalidated_at IS NULL),
        CONSTRAINT verification_tokens_attempts_non_negative CHECK (failed_attempts >= 0),
        CONSTRAINT verification_tokens_digest_format CHECK (token_digest ~ '^[0-9a-f]{64}$')
      );
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX verification_tokens_digest_uniq ON verification_tokens (token_digest);
    `);
    await queryRunner.query(`
      CREATE INDEX verification_tokens_user_purpose_idx
        ON verification_tokens (user_id, purpose, created_at DESC);
    `);

    /* -------------------------------------------------------- login_attempts */

    // ACC-015 and ACC-016. The identifier is a keyed digest of the normalised
    // address rather than the address, so this table is not a list of who
    // tried to sign in. Attempts are keyed by identifier whether or not an
    // account exists, which is what keeps a lock from revealing existence.
    //
    // An attempt is written as 'in_progress' before the throttle is
    // evaluated and settled afterwards. Concurrent attempts therefore see one
    // another, and a burst of parallel guesses cannot all slip under the
    // limit before any of them has been counted.
    await queryRunner.query(`
      CREATE TABLE login_attempts (
        id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        attempted_at       timestamptz NOT NULL,
        identifier_digest  text        NOT NULL,
        source_address     inet        NULL,
        user_id            uuid        NULL REFERENCES users (id),
        outcome            text        NOT NULL,
        CONSTRAINT login_attempts_outcome_valid
          CHECK (outcome IN ('in_progress', 'succeeded', 'mfa_challenged', 'invalid_credentials',
                             'mfa_failed', 'step_up_failed', 'locked', 'throttled', 'suspended'))
      );
    `);
    await queryRunner.query(`
      CREATE INDEX login_attempts_identifier_idx
        ON login_attempts (identifier_digest, attempted_at DESC);
    `);
    await queryRunner.query(`
      CREATE INDEX login_attempts_address_idx
        ON login_attempts (source_address, attempted_at DESC) WHERE source_address IS NOT NULL;
    `);
    await queryRunner.query(`
      CREATE INDEX login_attempts_user_idx ON login_attempts (user_id) WHERE user_id IS NOT NULL;
    `);

    /* ------------------------------------------------------- consent_records */

    // ACC-032 to ACC-034. One row per decision. Withdrawal is a new row, and
    // the trigger below makes amending or deleting an old one impossible.
    await queryRunner.query(`
      CREATE TABLE consent_records (
        id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id            uuid        NOT NULL REFERENCES users (id),
        purpose            text        NOT NULL,
        decision           text        NOT NULL,
        lawful_basis       text        NOT NULL,
        notice_version     text        NOT NULL,
        capture_mechanism  text        NOT NULL,
        recorded_at        timestamptz NOT NULL,
        correlation_id     text        NOT NULL,
        CONSTRAINT consent_records_purpose_valid
          CHECK (purpose IN ('terms_of_service', 'privacy_notice', 'marketing_email',
                             'marketing_sms', 'location_sharing')),
        CONSTRAINT consent_records_decision_valid CHECK (decision IN ('granted', 'withdrawn')),
        CONSTRAINT consent_records_lawful_basis_valid
          CHECK (lawful_basis IN ('consent', 'contract', 'legal_obligation',
                                  'legitimate_interests')),
        CONSTRAINT consent_records_capture_mechanism_valid
          CHECK (capture_mechanism IN ('registration_form', 'account_settings')),
        CONSTRAINT consent_records_notice_version_present
          CHECK (length(btrim(notice_version)) > 0),
        -- ACC-033: marketing rests on consent alone, which is what makes it
        -- withdrawable without touching the service relationship.
        CONSTRAINT consent_records_marketing_is_consent
          CHECK (purpose NOT IN ('marketing_email', 'marketing_sms') OR lawful_basis = 'consent')
      );
    `);
    await queryRunner.query(`
      CREATE INDEX consent_records_user_purpose_idx
        ON consent_records (user_id, purpose, recorded_at DESC, id DESC);
    `);
    await queryRunner.query(`
      CREATE TRIGGER consent_records_append_only
        BEFORE UPDATE OR DELETE ON consent_records
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation();
    `);

    /* -------------------------------------------------------------- comments */

    await queryRunner.query(`
      COMMENT ON TABLE users IS
        'One row per person. Personal fields are nulled on closure; the row stays. ACC-002, ACC-036.';
    `);
    await queryRunner.query(`
      COMMENT ON TABLE sessions IS
        'A sign-in and its refresh-token family. Rotation is a conditional generation bump. ACC-018 to ACC-024.';
    `);
    await queryRunner.query(`
      COMMENT ON TABLE verification_tokens IS
        'One-time tokens, stored as digests only, never valid beyond fifteen minutes. ACC-006.';
    `);
    await queryRunner.query(`
      COMMENT ON TABLE login_attempts IS
        'Sign-in outcomes keyed by identifier digest and source address, for throttling and locks. ACC-015, ACC-016.';
    `);
    await queryRunner.query(`
      COMMENT ON TABLE consent_records IS
        'Append-only consent decisions with lawful basis, notice version and capture mechanism. ACC-032 to ACC-034.';
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS consent_records_append_only ON consent_records`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS consent_records`);
    await queryRunner.query(`DROP TABLE IF EXISTS login_attempts`);
    await queryRunner.query(`DROP TABLE IF EXISTS verification_tokens`);
    await queryRunner.query(`DROP TABLE IF EXISTS sessions`);
    await queryRunner.query(`DROP TABLE IF EXISTS user_platform_roles`);
    await queryRunner.query(`DROP TABLE IF EXISTS user_credentials`);
    await queryRunner.query(`DROP TABLE IF EXISTS users`);
  }
}
