import {
  ConsentCaptureMechanism,
  ConsentDecision,
  ConsentPurpose,
  PlatformRole,
} from '@officialjwise/property-booking-contracts';
import type { DataSource, EntityManager } from 'typeorm';
import { FixedClock } from '@/common/clock/clock';
import type { AppConfig } from '@/config/app-config';
import { FactorSecrets } from './application/mfa/factor-secrets';
import { RecoveryCodesService } from './application/mfa/recovery-codes.service';
import { LAWFUL_BASIS_BY_PURPOSE } from './domain/account';
import { base32Encode } from './domain/totp';
import { AuthKeys } from './infrastructure/auth-keys';
import { createPasswordHasher } from './infrastructure/password-hashers';

const SEEDED_AT = '2026-01-01T00:00:00.000Z';
const ADMIN_TOTP_SECRET = Buffer.from('pmtp-local-seed-totp');

interface SeedPerson {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
}

/**
 * Synthetic accounts for local development: a guest, and a platform
 * administrator with two-step verification on, so the staff routes can be
 * tried. Every value here is public and fixed on purpose: a developer types
 * them, and a test can rely on them. That is why the seed refuses to run
 * anywhere but development and test.
 */
export const IDENTITY_SEED = Object.freeze({
  password: 'pmtp local seed password',
  guest: Object.freeze({
    id: '00000000-0000-4000-8000-000000000101',
    email: 'guest@pmtp.test',
    displayName: 'Ama Mensah',
  }),
  administrator: Object.freeze({
    id: '00000000-0000-4000-8000-000000000102',
    email: 'admin@pmtp.test',
    displayName: 'Kofi Boateng',
    factorId: '00000000-0000-4000-8000-000000000103',
    /** Base32, for typing into an authenticator app. */
    totpSecret: base32Encode(ADMIN_TOTP_SECRET),
    recoveryCodes: Object.freeze(
      Array.from(
        { length: 10 },
        (_, index) => `SEED-0000-0000-0000-0000-${String(index + 1).padStart(4, '0')}`,
      ),
    ),
  }),
});

/**
 * Creates the accounts, or puts them back as described above. Re-runnable:
 * each row is upserted by its fixed id, so a developer who changed a seeded
 * account gets it back as seeded, and nothing else is touched.
 */
export async function seedIdentity(dataSource: DataSource, config: AppConfig): Promise<string> {
  // An administrator whose password and authenticator secret are published
  // is a backdoor anywhere but a developer's machine or a test database.
  if (config.env !== 'development' && config.env !== 'test') {
    throw new Error(
      `The identity seed publishes its credentials and runs only in development or test, not ${config.env}`,
    );
  }
  const passwordHash = await (await createPasswordHasher()).hash(IDENTITY_SEED.password);
  const keys = new AuthKeys(config);
  const recoveryCodes = new RecoveryCodesService(new FixedClock(SEEDED_AT), keys);
  const { administrator } = IDENTITY_SEED;

  await dataSource.transaction(async (manager) => {
    for (const person of [IDENTITY_SEED.guest, administrator]) {
      await upsertActiveAccount(manager, person, passwordHash, config);
    }

    // Take any authenticator the developer set up out of use, then restore
    // the seeded one: one active authenticator per person.
    await manager.query(
      `UPDATE mfa_factors SET status = 'removed', secret_ciphertext = NULL, removed_at = $2
        WHERE user_id = $1 AND status <> 'removed' AND id <> $3`,
      [administrator.id, SEEDED_AT, administrator.factorId],
    );
    const sealed = new FactorSecrets(keys).seal(ADMIN_TOTP_SECRET, {
      id: administrator.factorId,
      userId: administrator.id,
    });
    await manager.query(
      `INSERT INTO mfa_factors (id, user_id, type, status, secret_ciphertext, last_used_step,
                                created_at, activated_at, removed_at)
       VALUES ($1, $2, 'totp', 'active', $3, NULL, $4, $4, NULL)
       ON CONFLICT (id) DO UPDATE
         SET status = 'active', secret_ciphertext = EXCLUDED.secret_ciphertext,
             last_used_step = NULL, activated_at = EXCLUDED.activated_at, removed_at = NULL`,
      [administrator.factorId, administrator.id, sealed, SEEDED_AT],
    );

    await recoveryCodes.store(manager, administrator.id, administrator.recoveryCodes);

    await manager.query(
      `INSERT INTO user_platform_roles (user_id, role, granted_at, granted_by)
       VALUES ($1, $2, $3, NULL) ON CONFLICT DO NOTHING`,
      [administrator.id, PlatformRole.Administrator, SEEDED_AT],
    );
  });

  return '2 accounts (guest, administrator with two-step verification)';
}

async function upsertActiveAccount(
  manager: EntityManager,
  person: SeedPerson,
  passwordHash: string,
  config: AppConfig,
): Promise<void> {
  await manager.query(
    `INSERT INTO users (id, status, email, email_normalized, email_verified_at, display_name, phone,
                        locale, time_zone, accepted_terms_version, accepted_terms_at,
                        accepted_privacy_version, accepted_privacy_at, created_at, updated_at,
                        suspended_at, closed_at)
     VALUES ($1, 'active', $2, lower($2), $3, $4, NULL, 'en-GH', 'Africa/Accra', $5, $3, $6, $3,
             $3, $3, NULL, NULL)
     ON CONFLICT (id) DO UPDATE
       SET status = 'active', email = EXCLUDED.email, email_normalized = EXCLUDED.email_normalized,
           email_verified_at = EXCLUDED.email_verified_at, display_name = EXCLUDED.display_name,
           accepted_terms_version = EXCLUDED.accepted_terms_version,
           accepted_terms_at = EXCLUDED.accepted_terms_at,
           accepted_privacy_version = EXCLUDED.accepted_privacy_version,
           accepted_privacy_at = EXCLUDED.accepted_privacy_at,
           updated_at = EXCLUDED.updated_at, suspended_at = NULL, closed_at = NULL`,
    [
      person.id,
      person.email,
      SEEDED_AT,
      person.displayName,
      config.legal.termsOfServiceVersion,
      config.legal.privacyNoticeVersion,
    ],
  );
  await manager.query(
    `INSERT INTO user_credentials (user_id, password_hash, password_changed_at, created_at, updated_at)
     VALUES ($1, $2, $3, $3, $3)
     ON CONFLICT (user_id) DO UPDATE
       SET password_hash = EXCLUDED.password_hash, password_changed_at = EXCLUDED.password_changed_at`,
    [person.id, passwordHash, SEEDED_AT],
  );

  // The acceptances a registration records, once: consent records are
  // append-only, and a re-run must not add a second acceptance.
  for (const [purpose, version] of [
    [ConsentPurpose.TermsOfService, config.legal.termsOfServiceVersion],
    [ConsentPurpose.PrivacyNotice, config.legal.privacyNoticeVersion],
  ] as const) {
    await manager.query(
      `INSERT INTO consent_records (user_id, purpose, decision, lawful_basis, notice_version,
                                    capture_mechanism, recorded_at, correlation_id)
       SELECT $1, $2, $3, $4, $5, $6, $7, 'seed'
        WHERE NOT EXISTS (SELECT 1 FROM consent_records WHERE user_id = $1 AND purpose = $2)`,
      [
        person.id,
        purpose,
        ConsentDecision.Granted,
        LAWFUL_BASIS_BY_PURPOSE[purpose],
        version,
        ConsentCaptureMechanism.RegistrationForm,
        SEEDED_AT,
      ],
    );
  }
}
