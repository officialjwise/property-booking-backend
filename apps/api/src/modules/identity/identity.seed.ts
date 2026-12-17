import { randomBytes } from 'node:crypto';
import {
  ConsentCaptureMechanism,
  ConsentDecision,
  ConsentPurpose,
  type PlatformRole,
} from '@officialjwise/property-booking-contracts';
import type { DataSource, EntityManager } from 'typeorm';
import { FixedClock } from '@/common/clock/clock';
import type { AppConfig } from '@/config/app-config';
import { FactorSecrets } from './application/mfa/factor-secrets';
import { RecoveryCodesService } from './application/mfa/recovery-codes.service';
import { LAWFUL_BASIS_BY_PURPOSE } from './domain/account';
import { generateRecoveryCodes } from './domain/recovery-codes';
import { otpauthUri, totp, TOTP_SECRET_BYTES } from './domain/totp';
import { AuthKeys } from './infrastructure/auth-keys';
import { createPasswordHasher } from './infrastructure/password-hashers';

const SEEDED_AT = '2026-01-01T00:00:00.000Z';

/** An authenticator the seed sets up for an account, as a person would with an app. */
export interface SeedAuthenticator {
  /** Fixed, so a re-run replaces the seeded authenticator rather than adding one. */
  readonly factorId: string;
  readonly secret: Buffer;
  readonly recoveryCodes: readonly string[];
}

/**
 * A synthetic account. The credentials are the caller's: generated where the
 * seed runs and handed to whoever needs them, never written in this
 * repository, so a seeded database can sit on a reachable server.
 */
export interface SeedAccount {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
  readonly password: string;
  /** Exactly these, after the seed runs. Staff need an authenticator. */
  readonly platformRoles: readonly PlatformRole[];
  readonly authenticator: SeedAuthenticator | null;
}

/** A new random authenticator secret and its recovery codes. */
export function newSeedAuthenticatorSecret(): { secret: Buffer; recoveryCodes: string[] } {
  return { secret: randomBytes(TOTP_SECRET_BYTES), recoveryCodes: generateRecoveryCodes() };
}

/** The code an authenticator app would show for `secret` at `unixSeconds`. */
export function seedAuthenticatorCode(secret: Buffer, unixSeconds: number): string {
  return totp(secret, unixSeconds);
}

/** The `otpauth://` link an authenticator app scans, as the enrolment endpoint gives it. */
export function seedAuthenticatorUri(config: AppConfig, email: string, secret: Buffer): string {
  return otpauthUri({ issuer: config.auth.mfaIssuer, accountName: email, secret });
}

/**
 * Creates the accounts, or puts them back as described. Re-runnable: each
 * row is upserted by its fixed id, a seeded account's platform roles are set
 * to exactly those given, and nothing else is touched. An account a person
 * closed or changed is restored, with the password given.
 */
export async function seedIdentity(
  dataSource: DataSource,
  config: AppConfig,
  accounts: readonly SeedAccount[],
): Promise<string> {
  // The runner refuses production too. A seeded staff account is a way in,
  // and production never has one it did not make through the API.
  if (config.env !== 'development' && config.env !== 'test') {
    throw new Error(`The identity seed runs only in development or test, not ${config.env}`);
  }
  const hasher = await createPasswordHasher();
  const keys = new AuthKeys(config);
  const recoveryCodes = new RecoveryCodesService(new FixedClock(SEEDED_AT), keys);
  const hashes = new Map<string, string>();
  for (const account of accounts) {
    hashes.set(account.id, await hasher.hash(account.password));
  }

  await dataSource.transaction(async (manager) => {
    for (const account of accounts) {
      await upsertActiveAccount(manager, account, hashes.get(account.id)!, config);
      if (account.authenticator !== null) {
        await restoreAuthenticator(manager, keys, recoveryCodes, account.id, account.authenticator);
      }
      // Roles first removed, then granted: a role needs an authenticator,
      // and an account without one keeps none.
      await manager.query(
        `DELETE FROM user_platform_roles WHERE user_id = $1 AND NOT (role::text = ANY($2::text[]))`,
        [account.id, account.platformRoles],
      );
      for (const role of account.platformRoles) {
        await manager.query(
          `INSERT INTO user_platform_roles (user_id, role, granted_at, granted_by)
           VALUES ($1, $2, $3, NULL) ON CONFLICT DO NOTHING`,
          [account.id, role, SEEDED_AT],
        );
      }
    }
  });

  const staff = accounts.filter((account) => account.platformRoles.length > 0).length;
  return `${accounts.length} accounts (${staff} staff, with two-step verification)`;
}

async function restoreAuthenticator(
  manager: EntityManager,
  keys: AuthKeys,
  recoveryCodes: RecoveryCodesService,
  userId: string,
  authenticator: SeedAuthenticator,
): Promise<void> {
  // Take any other authenticator out of use, then restore the seeded one:
  // one active authenticator per person.
  await manager.query(
    `UPDATE mfa_factors SET status = 'removed', secret_ciphertext = NULL, removed_at = $2
      WHERE user_id = $1 AND status <> 'removed' AND id <> $3`,
    [userId, SEEDED_AT, authenticator.factorId],
  );
  const sealed = new FactorSecrets(keys).seal(authenticator.secret, {
    id: authenticator.factorId,
    userId,
  });
  await manager.query(
    `INSERT INTO mfa_factors (id, user_id, type, status, secret_ciphertext, last_used_step,
                              created_at, activated_at, removed_at)
     VALUES ($1, $2, 'totp', 'active', $3, NULL, $4, $4, NULL)
     ON CONFLICT (id) DO UPDATE
       SET status = 'active', secret_ciphertext = EXCLUDED.secret_ciphertext,
           last_used_step = NULL, activated_at = EXCLUDED.activated_at, removed_at = NULL`,
    [authenticator.factorId, userId, sealed, SEEDED_AT],
  );
  await recoveryCodes.store(manager, userId, authenticator.recoveryCodes);
}

async function upsertActiveAccount(
  manager: EntityManager,
  account: SeedAccount,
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
      account.id,
      account.email,
      SEEDED_AT,
      account.displayName,
      config.legal.termsOfServiceVersion,
      config.legal.privacyNoticeVersion,
    ],
  );
  await manager.query(
    `INSERT INTO user_credentials (user_id, password_hash, password_changed_at, created_at, updated_at)
     VALUES ($1, $2, $3, $3, $3)
     ON CONFLICT (user_id) DO UPDATE
       SET password_hash = EXCLUDED.password_hash, password_changed_at = EXCLUDED.password_changed_at`,
    [account.id, passwordHash, SEEDED_AT],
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
        account.id,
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
