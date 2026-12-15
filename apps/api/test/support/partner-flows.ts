import {
  ListingIntent,
  PartnerEnvironment,
  PartnerFeedField,
  PartnerType,
  type CursorPageQuery,
  type PartnerFeedPage,
  type PartnerProfileView,
} from '@officialjwise/property-booking-contracts';
import { PartnerFeedSyncJob } from '../../src/modules/partners/application/partner-feed-sync';
import {
  GetPartnerProfileUseCase,
  ReadPartnerFeedUseCase,
} from '../../src/modules/partners/application/partner-feed.use-cases';
import {
  ApprovePartnerScopeUseCase,
  CreatePartnerUseCase,
  IssuePartnerCredentialUseCase,
  UpdatePartnerUseCase,
} from '../../src/modules/partners/application/partner-registry.use-cases';
import { PARTNER_ROUTES } from '../../src/modules/partners/application/partner-support';
import { feeAdministrator } from './fee-flows';
import type { ApplicationHarness } from './identity-harness';

const DAY_MS = 86_400_000;

/** Every field in the catalogue. */
export const ALL_FIELDS: readonly PartnerFeedField[] = Object.values(PartnerFeedField);

export interface PartnerOptions {
  readonly legalName?: string;
  readonly fields?: readonly PartnerFeedField[];
  readonly intents?: readonly ListingIntent[];
  /** The contract's instants; by default from now for a year. Null: no contract recorded. */
  readonly contract?: { readonly startsAt: Date; readonly endsAt: Date } | null;
  readonly rateLimitPerMinute?: number;
  readonly dailyItemVolume?: number;
  /** False: no scope approved, so the default, empty one applies. */
  readonly scope?: boolean;
}

export interface Partner {
  readonly id: string;
  readonly key: string;
  readonly credentialId: string;
  readonly keyId: string;
}

/**
 * A partner registered, its contract recorded, its scope approved and one
 * sandbox credential issued, each by a platform administrator freshly
 * re-authenticated, through the use-cases.
 */
export async function contractedPartner(
  harness: ApplicationHarness,
  options: PartnerOptions = {},
): Promise<Partner> {
  const administrator = await (await feeAdministrator(harness)).subject();
  const created = await harness.moduleRef.get(CreatePartnerUseCase).execute(administrator, {
    legalName: options.legalName ?? 'Coastal Homes Portal Ltd',
    type: PartnerType.Distribution,
    contactName: 'Partner Desk',
    contactEmail: 'feeds@partner.test',
    rateLimitPerMinute: options.rateLimitPerMinute ?? 600,
    dailyItemVolume: options.dailyItemVolume ?? 100_000,
  });
  const partnerId = created.partner.id;
  if (options.contract !== null) {
    const startsAt = options.contract?.startsAt ?? harness.clock.now();
    const endsAt = options.contract?.endsAt ?? new Date(harness.clock.nowMs() + 365 * DAY_MS);
    await harness.moduleRef.get(UpdatePartnerUseCase).execute(administrator, partnerId, {
      contract: {
        reference: `PA-${partnerId.slice(0, 8)}`,
        startsAt: startsAt.toISOString() as never,
        endsAt: endsAt.toISOString() as never,
      },
      version: created.partner.version,
    });
  }
  if (options.scope !== false) {
    await harness.moduleRef.get(ApprovePartnerScopeUseCase).execute(administrator, partnerId, {
      fields: options.fields ?? ALL_FIELDS,
      intents: options.intents ?? [ListingIntent.LongTermRent, ListingIntent.Sale],
      reason: 'Schedule 2 of the distribution agreement.',
    });
  }
  const issued = await harness.moduleRef
    .get(IssuePartnerCredentialUseCase)
    .execute(administrator, partnerId, {
      environment: PartnerEnvironment.Sandbox,
      integration: 'listing-sync',
    });
  return {
    id: partnerId,
    key: issued.key,
    credentialId: issued.credential.id,
    keyId: issued.credential.keyId,
  };
}

/** `GET /partner/listing-changes`, through the use-case, as the controller calls it. */
export function readFeed(
  harness: ApplicationHarness,
  key: string | undefined,
  query: CursorPageQuery = {},
): Promise<PartnerFeedPage> {
  return harness.moduleRef
    .get(ReadPartnerFeedUseCase)
    .execute({ key, method: 'GET', route: PARTNER_ROUTES.listingChanges }, query);
}

/** `GET /partner/profile`, through the use-case. */
export function partnerProfile(
  harness: ApplicationHarness,
  key: string | undefined,
): Promise<PartnerProfileView> {
  return harness.moduleRef
    .get(GetPartnerProfileUseCase)
    .execute({ key, method: 'GET', route: PARTNER_ROUTES.profile });
}

/** Every change after the start, read page by page to the end. */
export async function wholeFeed(
  harness: ApplicationHarness,
  key: string,
  limit = 100,
): Promise<PartnerFeedPage['items']> {
  const items: PartnerFeedPage['items'][number][] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await readFeed(harness, key, { limit, ...(cursor ? { cursor } : {}) });
    items.push(...page.items);
    cursor = page.pageInfo.nextCursor;
    if (!page.pageInfo.hasNextPage) return items;
  }
}

/** One run of the feed's sync job, which must succeed. */
export async function syncFeeds(harness: ApplicationHarness): Promise<void> {
  const record = await harness.moduleRef.get(PartnerFeedSyncJob).run();
  if (record.outcome !== 'succeeded') {
    throw new Error(`the partner feed sync did not succeed: ${JSON.stringify(record)}`);
  }
}
