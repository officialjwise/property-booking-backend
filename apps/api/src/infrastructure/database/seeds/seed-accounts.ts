import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { PlatformRole } from '@officialjwise/property-booking-contracts';
import type { AppConfig } from '@/config/app-config';
import {
  newSeedAuthenticatorSecret,
  seedAuthenticatorUri,
  type SeedAccount,
} from '@/modules/identity/public';

/**
 * The seeded people. Identifiers, addresses and names are fixed and public;
 * credentials are not, and live only in the credentials file the runner
 * writes outside the repository.
 *
 * Every address is one of Resend's test recipients, so a notice the seeded
 * world sends (a reservation answered, an account closed) is accepted and
 * dropped by the provider on a server that sends real mail, and reaches no
 * real person. Names are invented.
 */
export const SEED_PEOPLE = {
  guest: person(
    '101',
    'guest',
    'Ama Mensah',
    [],
    'Books short stays; has a reservation in each state',
  ),
  platformAdministrator: staff('102', '103', 'admin', 'Kofi Boateng', PlatformRole.Administrator),
  host: person(
    '104',
    'host',
    'Efua Asante',
    [],
    'Administrator of an owner organization; lists her own short stay and answers its reservations',
  ),
  agencyAdministrator: person(
    '105',
    'agency',
    'Kwame Darko',
    [],
    'Administrator and licensed agent of an agency; lists a house for sale and one to let',
  ),
  verificationOfficer: staff(
    '106',
    '107',
    'officer',
    'Abena Owusu',
    PlatformRole.VerificationOfficer,
  ),
  moderator: staff('108', '109', 'moderator', 'Yaw Mensah', PlatformRole.Moderator),
  financeOperator: staff('10a', '10b', 'finance', 'Akosua Danso', PlatformRole.FinanceOperator),
  supportAgent: staff('10c', '10d', 'support', 'Kojo Antwi', PlatformRole.SupportAgent),
  analyst: staff('10e', '10f', 'analyst', 'Esi Quaye', PlatformRole.Analyst),
  // The roles are separate by design (ADM-001), and no one role does everything.
  // Somebody who runs the whole platform holds every one of them.
  superAdministrator: staff(
    '110',
    '111',
    'superadmin',
    'Nana Adjei',
    ...Object.values(PlatformRole),
  ),
} as const;

export type SeedPersonKey = keyof typeof SEED_PEOPLE;

export interface SeedPerson {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
  readonly platformRoles: readonly PlatformRole[];
  /** Staff only: the fixed id of the seeded authenticator. */
  readonly factorId: string | null;
  /** What the account is for, in the account list. */
  readonly purpose: string;
}

function person(
  suffix: string,
  label: string,
  displayName: string,
  platformRoles: readonly PlatformRole[],
  purpose: string,
): SeedPerson {
  return {
    id: `00000000-0000-4000-8000-000000000${suffix}`,
    email: `delivered+pmtp-${label}@resend.dev`,
    displayName,
    platformRoles,
    factorId: null,
    purpose,
  };
}

function staff(
  suffix: string,
  factorSuffix: string,
  label: string,
  displayName: string,
  ...roles: readonly PlatformRole[]
): SeedPerson {
  return {
    ...person(suffix, label, displayName, roles, `Platform staff: ${roles.join(', ')}`),
    factorId: `00000000-0000-4000-8000-000000000${factorSuffix}`,
  };
}

/** One account's credentials, as stored in the credentials file. */
interface StoredCredentials {
  readonly password: string;
  /** Hex, for the seed to read back. */
  readonly authenticatorSecretHex?: string;
  readonly recoveryCodes?: readonly string[];
}

interface CredentialsFile {
  readonly note: string;
  readonly accounts: Readonly<Record<string, StoredCredentials>>;
}

/**
 * The accounts with their credentials: read from `path` when it exists, so a
 * re-run keeps the passwords and authenticators people already use, and
 * generated for any account the file lacks. The file is written back, mode
 * 600, before anything uses it.
 */
export function loadSeedAccounts(path: string): Record<SeedPersonKey, SeedAccount> {
  const stored: Record<string, StoredCredentials> = existsSync(path)
    ? { ...(JSON.parse(readFileSync(path, 'utf8')) as CredentialsFile).accounts }
    : {};
  const accounts = {} as Record<SeedPersonKey, SeedAccount>;
  for (const key of Object.keys(SEED_PEOPLE) as SeedPersonKey[]) {
    const seeded: SeedPerson = SEED_PEOPLE[key];
    let credentials = stored[key];
    if (
      credentials === undefined ||
      (seeded.factorId !== null && !credentials.authenticatorSecretHex)
    ) {
      const authenticator = seeded.factorId === null ? null : newSeedAuthenticatorSecret();
      credentials = {
        password: randomBytes(18).toString('base64url'),
        ...(authenticator && {
          authenticatorSecretHex: authenticator.secret.toString('hex'),
          recoveryCodes: authenticator.recoveryCodes,
        }),
      };
      stored[key] = credentials;
    }
    accounts[key] = {
      id: seeded.id,
      email: seeded.email,
      displayName: seeded.displayName,
      password: credentials.password,
      platformRoles: seeded.platformRoles,
      authenticator:
        seeded.factorId === null
          ? null
          : {
              factorId: seeded.factorId,
              secret: Buffer.from(credentials.authenticatorSecretHex!, 'hex'),
              recoveryCodes: credentials.recoveryCodes ?? [],
            },
    };
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const file: CredentialsFile = {
    note: 'Seeded synthetic accounts. Credentials: never commit, never paste into a ticket.',
    accounts: stored,
  };
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return accounts;
}

/**
 * The account list for the people who sign in, as Markdown: who each account
 * is, and how to sign in as it. Written beside the credentials file, mode 600,
 * because it carries the same secrets.
 */
export function accountList(
  config: AppConfig,
  accounts: Record<SeedPersonKey, SeedAccount>,
  baseUrl: string,
): string {
  const lines = [
    '# Seeded accounts',
    '',
    `API: ${baseUrl}. Sign in with \`POST /auth/sessions\` and the email and password below.`,
    'Staff accounts answer `202` with a challenge; complete it at `POST /auth/mfa-verifications`',
    'with a code from an authenticator app set up with the key or link below, or a recovery code.',
    '',
    'Synthetic accounts on a semi-public server. Never put real personal data in them.',
    '',
  ];
  for (const key of Object.keys(SEED_PEOPLE) as SeedPersonKey[]) {
    const seeded: SeedPerson = SEED_PEOPLE[key];
    const account = accounts[key];
    lines.push(`## ${seeded.displayName}`, '');
    lines.push(`- Email: \`${account.email}\``);
    lines.push(`- Password: \`${account.password}\``);
    lines.push(`- Role: ${seeded.purpose}`);
    if (account.authenticator !== null) {
      lines.push(
        `- Authenticator link: \`${seedAuthenticatorUri(config, account.email, account.authenticator.secret)}\``,
        `- Recovery codes: ${account.authenticator.recoveryCodes.map((code) => `\`${code}\``).join(', ')}`,
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}
