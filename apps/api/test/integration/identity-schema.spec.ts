import type { DataSource } from 'typeorm';
import { closeTestDataSource, getTestDataSource, truncateAll } from '../database-harness';

/**
 * The identity rules that hold in the database, whatever the application
 * does. Each test inserts a row the application would never write and
 * expects the engine to refuse it.
 */
describe('identity schema constraints', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = await getTestDataSource();
  });

  beforeEach(async () => {
    await truncateAll(dataSource);
  });

  afterAll(async () => {
    await closeTestDataSource();
  });

  const USER = '11111111-1111-4111-8111-111111111111';

  async function insertActiveUser(id = USER, email = 'person@example.test'): Promise<void> {
    await dataSource.query(
      `INSERT INTO users (id, status, email, email_normalized, email_verified_at, display_name,
                          locale, time_zone, accepted_terms_version, accepted_terms_at,
                          accepted_privacy_version, accepted_privacy_at)
       VALUES ($1, 'active', $2, lower($2), now(), 'Person', 'en-GH', 'Africa/Accra',
               '2026-12-01', now(), '2026-12-01', now())`,
      [id, email],
    );
  }

  it('makes addresses unique regardless of case (ACC-003)', async () => {
    await insertActiveUser();

    await expect(
      insertActiveUser('22222222-2222-4222-8222-222222222222', 'PERSON@example.test'),
    ).rejects.toThrow(/users_email_normalized_uniq/);
  });

  it('refuses an active account missing what verification sets', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO users (id, status, email, email_normalized, locale, time_zone)
         VALUES ($1, 'active', 'a@example.test', 'a@example.test', 'en-GH', 'Africa/Accra')`,
        [USER],
      ),
    ).rejects.toThrow(/users_verified_account_complete/);
  });

  it('refuses a closed account that still holds contact details (ACC-036)', async () => {
    await insertActiveUser();

    await expect(
      dataSource.query(`UPDATE users SET status = 'closed', closed_at = now() WHERE id = $1`, [
        USER,
      ]),
    ).rejects.toThrow(/users_closed_is_anonymised/);
  });

  it('refuses a one-time token valid for more than fifteen minutes (ACC-006)', async () => {
    await insertActiveUser();

    await expect(
      dataSource.query(
        `INSERT INTO verification_tokens (id, user_id, purpose, token_digest, created_at, expires_at)
         VALUES (gen_random_uuid(), $1, 'password_reset', repeat('a', 64), now(), now() + interval '16 minutes')`,
        [USER],
      ),
    ).rejects.toThrow(/verification_tokens_lifetime_bounded/);
  });

  it('refuses to store a token instead of its digest', async () => {
    await insertActiveUser();

    await expect(
      dataSource.query(
        `INSERT INTO verification_tokens (id, user_id, purpose, token_digest, created_at, expires_at)
         VALUES (gen_random_uuid(), $1, 'password_reset', 'raw-token-value', now(), now() + interval '5 minutes')`,
        [USER],
      ),
    ).rejects.toThrow(/verification_tokens_digest_format/);
  });

  it('refuses a session claiming multi-factor assurance with one factor', async () => {
    await insertActiveUser();

    await expect(
      dataSource.query(
        `INSERT INTO sessions (id, user_id, assurance_level, authentication_methods, authenticated_at,
                               created_at, expires_at)
         VALUES (gen_random_uuid(), $1, 'aal2', ARRAY['password'], now(), now(), now() + interval '1 day')`,
        [USER],
      ),
    ).rejects.toThrow(/sessions_aal2_is_multi_factor/);
  });

  it('refuses a revoked session without a reason', async () => {
    await insertActiveUser();

    await expect(
      dataSource.query(
        `INSERT INTO sessions (id, user_id, status, assurance_level, authentication_methods,
                               authenticated_at, created_at, expires_at, revoked_at)
         VALUES (gen_random_uuid(), $1, 'revoked', 'aal1', ARRAY['password'], now(), now(),
                 now() + interval '1 day', now())`,
        [USER],
      ),
    ).rejects.toThrow(/sessions_revocation_consistent/);
  });

  it('refuses a password hash that does not name its algorithm (ACC-012)', async () => {
    await insertActiveUser();

    await expect(
      dataSource.query(
        `INSERT INTO user_credentials (user_id, password_hash, password_changed_at)
         VALUES ($1, 'plaintext-or-md5', now())`,
        [USER],
      ),
    ).rejects.toThrow(/user_credentials_hash_self_describing/);
  });

  it('refuses a self-granted platform role', async () => {
    await insertActiveUser();

    await expect(
      dataSource.query(
        `INSERT INTO user_platform_roles (user_id, role, granted_at, granted_by)
         VALUES ($1, 'platform_administrator', now(), $1)`,
        [USER],
      ),
    ).rejects.toThrow(/user_platform_roles_not_self_granted/);
  });

  describe('consent records (ACC-032 to ACC-034)', () => {
    async function grant(): Promise<string> {
      const rows = await dataSource.query<Array<{ id: string }>>(
        `INSERT INTO consent_records (user_id, purpose, decision, lawful_basis, notice_version,
                                      capture_mechanism, recorded_at, correlation_id)
         VALUES ($1, 'marketing_email', 'granted', 'consent', '2026-12-01', 'account_settings', now(), 'c')
         RETURNING id`,
        [USER],
      );
      return rows[0]!.id;
    }

    it('cannot be amended: a withdrawal must be a new record', async () => {
      await insertActiveUser();
      const id = await grant();

      await expect(
        dataSource.query(`UPDATE consent_records SET decision = 'withdrawn' WHERE id = $1`, [id]),
      ).rejects.toThrow(/append-only/);
    });

    it('cannot be deleted', async () => {
      await insertActiveUser();
      const id = await grant();

      await expect(
        dataSource.query(`DELETE FROM consent_records WHERE id = $1`, [id]),
      ).rejects.toThrow(/append-only/);
    });

    it('rests marketing on consent, never on another basis', async () => {
      await insertActiveUser();

      await expect(
        dataSource.query(
          `INSERT INTO consent_records (user_id, purpose, decision, lawful_basis, notice_version,
                                        capture_mechanism, recorded_at, correlation_id)
           VALUES ($1, 'marketing_sms', 'granted', 'legitimate_interests', '2026-12-01',
                   'account_settings', now(), 'c')`,
          [USER],
        ),
      ).rejects.toThrow(/consent_records_marketing_is_consent/);
    });
  });

  it('indexes every identity foreign key', async () => {
    const unindexed = await dataSource.query<Array<{ table_name: string; column_name: string }>>(
      `SELECT c.conrelid::regclass::text AS table_name, a.attname AS column_name
         FROM pg_constraint c
         JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
        WHERE c.contype = 'f'
          AND c.conrelid::regclass::text IN ('user_credentials', 'user_platform_roles', 'sessions',
                                             'verification_tokens', 'login_attempts', 'consent_records')
          AND NOT EXISTS (
                SELECT 1 FROM pg_index i
                 WHERE i.indrelid = c.conrelid AND i.indkey[0] = a.attnum)`,
    );

    expect(unindexed).toEqual([]);
  });
});
