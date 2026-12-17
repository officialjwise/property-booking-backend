import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DataSource } from 'typeorm';
import type { AppConfig } from '@/config/app-config';
import { seedIdentity, type SeedAccount } from '@/modules/identity/public';
import { seedPlatform } from './platform.seed';
import { accountList, loadSeedAccounts, SEED_PEOPLE, type SeedPersonKey } from './seed-accounts';
import { SeedClient } from './seed-client';
import { AGENCY_OFFERS, SHORT_STAYS, type SeedOffer } from './seed-catalogue';
import { seedWorld, type SeedListingKey, type SeedWorld } from './world.seed';

export interface SeedInput {
  readonly dataSource: DataSource;
  readonly config: AppConfig;
  /** The running application the world is built through, such as `http://127.0.0.1:41234`. */
  readonly baseUrl: string;
  readonly drainOutbox: () => Promise<void>;
  readonly nowMs: () => number;
  /** Where the credentials are kept between runs. Never inside the repository's tracked files. */
  readonly credentialsPath: string;
  /** The address people sign in at, for the account list. Defaults to `baseUrl`. */
  readonly publicUrl?: string;
  readonly log: (line: string) => void;
}

export interface SeedResult {
  readonly accounts: Record<SeedPersonKey, SeedAccount>;
  readonly world: SeedWorld;
  /** The account list, with credentials, beside the credentials file. */
  readonly accountListPath: string;
}

/**
 * Deterministic, synthetic seed data: the accounts, by fixed identifier and
 * with credentials generated where the seed runs, and a small world built
 * through the API on top of them. Re-runnable: see `seedWorld`.
 */
export async function seedAll(input: SeedInput): Promise<SeedResult> {
  const accounts = loadSeedAccounts(input.credentialsPath);
  input.log(await seedPlatform(input.dataSource));
  input.log(await seedIdentity(input.dataSource, input.config, Object.values(accounts)));

  const world = await seedWorld({
    client: new SeedClient(input.baseUrl, input.nowMs),
    accounts,
    drainOutbox: input.drainOutbox,
    nowMs: input.nowMs,
    log: input.log,
  });

  const publicUrl = input.publicUrl ?? input.baseUrl;
  const accountListPath = join(dirname(input.credentialsPath), 'accounts.md');
  writeFileSync(
    accountListPath,
    `${accountList(input.config, accounts, `${publicUrl}/api/v1`)}\n${worldSummary(world)}`,
    { mode: 0o600 },
  );
  return { accounts, world, accountListPath };
}

/** What the world holds, by identifier. Carries no credential. */
export function worldSummary(world: SeedWorld): string {
  const reservations = Object.entries(world.reservations)
    .map(([status, ids]) => `- ${status}: ${ids.map((id) => `\`${id}\``).join(', ')}`)
    .join('\n');
  return [
    '# Seeded world',
    '',
    `- Host organization (owner, ${SEED_PEOPLE.host.displayName}): \`${world.hostOrganizationId}\``,
    `- Agency (${SEED_PEOPLE.agencyAdministrator.displayName}): \`${world.agencyOrganizationId}\``,
    ...Object.entries<SeedOffer>({ ...SHORT_STAYS, ...AGENCY_OFFERS }).map(
      ([key, offer]) =>
        `- ${offer.title}: \`${world.listings[key as SeedListingKey]}\` (${offer.intent}${
          offer.unit !== null && offer.unit.capacity > 1 ? `, ${offer.unit.capacity} units` : ''
        })`,
    ),
    `- Storefront: \`/storefronts/${world.storefrontSlug}\``,
    '',
    "The guest's reservations of the cottage:",
    '',
    reservations,
    '',
  ].join('\n');
}
