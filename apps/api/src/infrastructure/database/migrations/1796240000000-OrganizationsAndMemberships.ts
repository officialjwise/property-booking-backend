import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Organizations, their members, invitations, agent and owner profiles,
 * branches, and the notices an organization is sent.
 *
 * Satisfies: ORG-001 to ORG-015, LEG-002 (licence fields), ORG-019 (notices).
 *
 * These are the first organization-owned tables. Every one of them is
 * reached only through `TenantScopedRepository`, which the
 * `pmtp/tenant-scoped-access` lint rule enforces, and every one is listed in
 * `eslint-rules/organization-owned-entities.json`, which an integration test
 * checks against this schema. ADR-0008.
 */
export class OrganizationsAndMemberships1796240000000 implements MigrationInterface {
  name = 'OrganizationsAndMemberships1796240000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    /* -------------------------------------------------------- organizations */

    // ORG-004: only an active organization acts. The timestamps say when it
    // last entered each state, and the checks keep them honest.
    await queryRunner.query(`
      CREATE TABLE organizations (
        id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        type          text        NOT NULL,
        status        text        NOT NULL DEFAULT 'draft',
        legal_name    text        NOT NULL,
        display_name  text        NOT NULL,
        country_code  text        NOT NULL,
        created_by    uuid        NOT NULL REFERENCES users (id),
        created_at    timestamptz NOT NULL,
        updated_at    timestamptz NOT NULL,
        activated_at  timestamptz NULL,
        suspended_at  timestamptz NULL,
        closed_at     timestamptz NULL,
        CONSTRAINT organizations_type_valid
          CHECK (type IN ('agency', 'owner', 'developer', 'host_operator', 'property_manager')),
        CONSTRAINT organizations_status_valid
          CHECK (status IN ('draft', 'pending_verification', 'active', 'suspended', 'closed')),
        CONSTRAINT organizations_legal_name_length
          CHECK (char_length(btrim(legal_name)) BETWEEN 1 AND 200),
        CONSTRAINT organizations_display_name_length
          CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 100),
        CONSTRAINT organizations_country_code_format CHECK (country_code ~ '^[A-Z]{2}$'),
        CONSTRAINT organizations_active_was_activated
          CHECK (status NOT IN ('active', 'suspended') OR activated_at IS NOT NULL),
        CONSTRAINT organizations_suspension_timestamped
          CHECK (status <> 'suspended' OR suspended_at IS NOT NULL),
        CONSTRAINT organizations_closure_timestamped
          CHECK ((status = 'closed') = (closed_at IS NOT NULL))
      );
    `);
    await queryRunner.query(
      `CREATE INDEX organizations_created_by_idx ON organizations (created_by)`,
    );

    /* ------------------------------------------------------- owner_profiles */

    // What an owner organization is. Payout and tax details join it in phase 7.
    await queryRunner.query(`
      CREATE TABLE owner_profiles (
        organization_id  uuid        PRIMARY KEY REFERENCES organizations (id),
        owner_kind       text        NOT NULL,
        created_at       timestamptz NOT NULL,
        CONSTRAINT owner_profiles_owner_kind_valid CHECK (owner_kind IN ('individual', 'company'))
      );
    `);

    /* --------------------------------------------- organization_invitations */

    // ORG-009, ORG-010. Addressed to an email address, accepted only by the
    // account verified at that address. The address is erased once the
    // invitation is answered: the membership it created says who joined.
    await queryRunner.query(`
      CREATE TABLE organization_invitations (
        id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id   uuid        NOT NULL REFERENCES organizations (id),
        email_normalized  text        NULL,
        role              text        NOT NULL,
        status            text        NOT NULL DEFAULT 'pending',
        invited_by        uuid        NOT NULL REFERENCES users (id),
        created_at        timestamptz NOT NULL,
        expires_at        timestamptz NOT NULL,
        responded_at      timestamptz NULL,
        responded_by      uuid        NULL REFERENCES users (id),
        CONSTRAINT organization_invitations_role_valid
          CHECK (role IN ('org_administrator', 'org_agent', 'org_finance', 'org_read_only')),
        CONSTRAINT organization_invitations_status_valid
          CHECK (status IN ('pending', 'accepted', 'revoked')),
        CONSTRAINT organization_invitations_email_while_pending
          CHECK ((status = 'pending') = (email_normalized IS NOT NULL)),
        CONSTRAINT organization_invitations_email_normalized
          CHECK (email_normalized IS NULL OR (email_normalized = lower(email_normalized)
            AND position('@' IN email_normalized) > 1 AND char_length(email_normalized) <= 254)),
        CONSTRAINT organization_invitations_response_consistent
          CHECK ((status = 'pending') = (responded_at IS NULL)
            AND (status = 'pending') = (responded_by IS NULL)),
        CONSTRAINT organization_invitations_lifetime_bounded
          CHECK (expires_at > created_at AND expires_at <= created_at + interval '30 days')
      );
    `);
    // One live invitation per address per organization.
    await queryRunner.query(`
      CREATE UNIQUE INDEX organization_invitations_pending_uniq
        ON organization_invitations (organization_id, email_normalized) WHERE status = 'pending';
    `);
    // "My invitations": everything pending for the signed-in address.
    await queryRunner.query(`
      CREATE INDEX organization_invitations_email_idx
        ON organization_invitations (email_normalized) WHERE status = 'pending';
    `);
    await queryRunner.query(`
      CREATE INDEX organization_invitations_organization_idx
        ON organization_invitations (organization_id, created_at DESC, id DESC);
    `);
    await queryRunner.query(`
      CREATE INDEX organization_invitations_invited_by_idx ON organization_invitations (invited_by);
    `);
    await queryRunner.query(`
      CREATE INDEX organization_invitations_responded_by_idx
        ON organization_invitations (responded_by) WHERE responded_by IS NOT NULL;
    `);

    /* -------------------------------------------- organization_memberships */

    // ORG-009 to ORG-012. A removed membership is kept, so what the member did
    // stays attributable; one active membership per person per organization.
    await queryRunner.query(`
      CREATE TABLE organization_memberships (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id  uuid        NOT NULL REFERENCES organizations (id),
        user_id          uuid        NOT NULL REFERENCES users (id),
        role             text        NOT NULL,
        status           text        NOT NULL DEFAULT 'active',
        invitation_id    uuid        NULL REFERENCES organization_invitations (id),
        joined_at        timestamptz NOT NULL,
        updated_at       timestamptz NOT NULL,
        removed_at       timestamptz NULL,
        removed_by       uuid        NULL REFERENCES users (id),
        removal_reason   text        NULL,
        CONSTRAINT organization_memberships_role_valid
          CHECK (role IN ('org_administrator', 'org_agent', 'org_finance', 'org_read_only')),
        CONSTRAINT organization_memberships_status_valid CHECK (status IN ('active', 'removed')),
        CONSTRAINT organization_memberships_removal_consistent
          CHECK ((status = 'removed') = (removed_at IS NOT NULL)
            AND (status = 'active' OR removed_by IS NOT NULL)),
        CONSTRAINT organization_memberships_removal_reason_length
          CHECK (removal_reason IS NULL OR char_length(removal_reason) <= 500)
      );
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX organization_memberships_active_uniq
        ON organization_memberships (organization_id, user_id) WHERE status = 'active';
    `);
    // The member list, oldest first, and the organization_id foreign key.
    await queryRunner.query(`
      CREATE INDEX organization_memberships_organization_idx
        ON organization_memberships (organization_id, joined_at, id);
    `);
    // Resolving a person's memberships on every request, and the user_id key.
    await queryRunner.query(`
      CREATE INDEX organization_memberships_user_idx ON organization_memberships (user_id, status);
    `);
    await queryRunner.query(`
      CREATE INDEX organization_memberships_invitation_idx
        ON organization_memberships (invitation_id) WHERE invitation_id IS NOT NULL;
    `);
    await queryRunner.query(`
      CREATE INDEX organization_memberships_removed_by_idx
        ON organization_memberships (removed_by) WHERE removed_by IS NOT NULL;
    `);

    // ORG-011. An organization that is not closed keeps at least one active
    // administrator. Checked at commit, after taking the organization row's
    // lock, so that two transactions each demoting a different administrator
    // are serialised and the second sees the first: without the lock, each
    // would see the other's administrator still in place and both would
    // commit. The use-cases take the same lock first and refuse with
    // LAST_ADMINISTRATOR; this is what holds if one of them ever does not.
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION pmtp_organization_keeps_an_administrator() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.role = 'org_administrator' AND OLD.status = 'active'
           AND (NEW.role <> 'org_administrator' OR NEW.status <> 'active') THEN
          PERFORM 1 FROM organizations WHERE id = OLD.organization_id AND status <> 'closed'
            FOR UPDATE;
          IF FOUND AND NOT EXISTS (
            SELECT 1 FROM organization_memberships
             WHERE organization_id = OLD.organization_id
               AND role = 'org_administrator' AND status = 'active') THEN
            RAISE EXCEPTION 'An organization keeps at least one administrator'
              USING ERRCODE = '23514', CONSTRAINT = 'organization_memberships_keep_an_administrator';
          END IF;
        END IF;
        RETURN NULL;
      END;
      $$;
    `);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER organization_memberships_keep_an_administrator
        AFTER UPDATE ON organization_memberships
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION pmtp_organization_keeps_an_administrator();
    `);

    /* ------------------------------------------------------- agent_profiles */

    // ORG-013, LEG-002. The licence an agent practises under, as printed on
    // it. Whether it is valid is never stored: it is derived from the
    // licence verification and the expiry date on every read.
    await queryRunner.query(`
      CREATE TABLE agent_profiles (
        id                         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id            uuid        NOT NULL REFERENCES organizations (id),
        user_id                    uuid        NOT NULL REFERENCES users (id),
        licence_number             text        NULL,
        licence_class              text        NULL,
        licence_issuing_authority  text        NULL,
        licence_expires_on         date        NULL,
        created_at                 timestamptz NOT NULL,
        updated_at                 timestamptz NOT NULL,
        CONSTRAINT agent_profiles_licence_complete
          CHECK ((licence_number IS NULL) = (licence_class IS NULL)
            AND (licence_number IS NULL) = (licence_issuing_authority IS NULL)
            AND (licence_number IS NULL) = (licence_expires_on IS NULL)),
        CONSTRAINT agent_profiles_licence_lengths
          CHECK (licence_number IS NULL OR (
            char_length(btrim(licence_number)) BETWEEN 1 AND 64
            AND char_length(btrim(licence_class)) BETWEEN 1 AND 64
            AND char_length(btrim(licence_issuing_authority)) BETWEEN 1 AND 200))
      );
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX agent_profiles_member_uniq ON agent_profiles (organization_id, user_id);
    `);
    await queryRunner.query(`CREATE INDEX agent_profiles_user_idx ON agent_profiles (user_id)`);

    /* ------------------------------------------------------------- branches */

    await queryRunner.query(`
      CREATE TABLE branches (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id  uuid        NOT NULL REFERENCES organizations (id),
        name             text        NOT NULL,
        created_by       uuid        NOT NULL REFERENCES users (id),
        created_at       timestamptz NOT NULL,
        CONSTRAINT branches_name_length CHECK (char_length(btrim(name)) BETWEEN 1 AND 100)
      );
    `);
    // Names are unique within an organization, ignoring case. The index also
    // serves the organization_id foreign key.
    await queryRunner.query(`
      CREATE UNIQUE INDEX branches_organization_name_uniq ON branches (organization_id, lower(name));
    `);
    await queryRunner.query(`CREATE INDEX branches_created_by_idx ON branches (created_by)`);

    /* ------------------------------------------------- organization_notices */

    // ORG-019: the organization is told, with the reason, whenever its
    // standing or authority changes. Written by outbox handlers, so a
    // redelivered event must not write a second notice: the source event id
    // is unique. Append-only.
    await queryRunner.query(`
      CREATE TABLE organization_notices (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id  uuid        NOT NULL REFERENCES organizations (id),
        kind             text        NOT NULL,
        reason           text        NOT NULL,
        reference_type   text        NOT NULL,
        reference_id     uuid        NOT NULL,
        details          jsonb       NOT NULL DEFAULT '{}'::jsonb,
        source_event_id  uuid        NOT NULL,
        created_at       timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT organization_notices_kind_valid
          CHECK (kind IN ('organization_status_changed', 'mandate_revoked', 'mandate_expired',
                          'verification_expired')),
        CONSTRAINT organization_notices_reason_present
          CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500)
      );
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX organization_notices_source_uniq
        ON organization_notices (organization_id, source_event_id);
    `);
    await queryRunner.query(`
      CREATE INDEX organization_notices_organization_idx
        ON organization_notices (organization_id, created_at DESC, id DESC);
    `);

    /* ------------------------------------------------------ append-only and no deletes */

    // Nothing here that has been acted on is ever deleted: a membership,
    // invitation or profile is ended by a status, and a notice is history.
    for (const table of [
      'organizations',
      'owner_profiles',
      'organization_invitations',
      'organization_memberships',
      'agent_profiles',
      'branches',
    ]) {
      await queryRunner.query(`
        CREATE TRIGGER ${table}_no_delete BEFORE DELETE ON ${table}
          FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation();
      `);
    }
    await queryRunner.query(`
      CREATE TRIGGER organization_notices_append_only
        BEFORE UPDATE OR DELETE ON organization_notices
        FOR EACH ROW EXECUTE FUNCTION pmtp_forbid_mutation();
    `);

    /* -------------------------------------------------------------- comments */

    await queryRunner.query(`
      COMMENT ON TABLE organizations IS
        'The boundary of data access. Never, by itself, authority over a property. ORG-001 to ORG-006.';
    `);
    await queryRunner.query(`
      COMMENT ON TABLE organization_memberships IS
        'Who belongs to an organization, in which role. Removal is a status; the row stays. ORG-009 to ORG-012.';
    `);
    await queryRunner.query(`
      COMMENT ON TABLE organization_invitations IS
        'Invitations by email address. The address is erased once answered. ORG-009, ORG-010.';
    `);
    await queryRunner.query(`
      COMMENT ON TABLE agent_profiles IS
        'The licence an agent practises under, as printed. Validity is derived, never stored. ORG-013, LEG-002.';
    `);
    await queryRunner.query(`
      COMMENT ON TABLE organization_notices IS
        'What an organization was told about a change to its standing or authority, and why. ORG-019.';
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS organization_notices`);
    await queryRunner.query(`DROP TABLE IF EXISTS branches`);
    await queryRunner.query(`DROP TABLE IF EXISTS agent_profiles`);
    await queryRunner.query(`DROP TABLE IF EXISTS organization_memberships`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS pmtp_organization_keeps_an_administrator()`);
    await queryRunner.query(`DROP TABLE IF EXISTS organization_invitations`);
    await queryRunner.query(`DROP TABLE IF EXISTS owner_profiles`);
    await queryRunner.query(`DROP TABLE IF EXISTS organizations`);
  }
}
