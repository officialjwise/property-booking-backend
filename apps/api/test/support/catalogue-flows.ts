import {
  ImageContentType,
  ListingIntent,
  ListingReviewOutcome,
  PlatformRole,
  PriceBasis,
  PropertyType,
  VerificationSubjectType,
  asCurrencyCode,
  type CreateListingRequest,
  type CreatePropertyRequest,
  type ListingPrice,
} from '@officialjwise/property-booking-contracts';
import {
  CreateListingUseCase,
  SubmitListingUseCase,
} from '../../src/modules/listings/application/listing.use-cases';
import { PublishListingUseCase } from '../../src/modules/listings/application/publish-gate';
import {
  ClaimListingReviewUseCase,
  DecideListingReviewUseCase,
} from '../../src/modules/listings/application/review.use-cases';
import {
  ReceiveMediaUploadUseCase,
  RequestMediaUploadUseCase,
} from '../../src/modules/media/application/media.use-cases';
import { jpegWithLocation } from './evidence-files';
import {
  ModerationAction,
  ReportReason,
  type ModeratedContentType,
} from '@officialjwise/property-booking-contracts';
import { OrganizationScope } from '../../src/modules/authorization/domain/organization-scope';
import { ReportContentUseCase } from '../../src/modules/moderation/application/report.use-case';
import {
  ClaimModerationFlagUseCase,
  DecideModerationFlagUseCase,
} from '../../src/modules/moderation/application/queue.use-cases';
import { ModerationTables } from '../../src/modules/moderation/infrastructure/moderation-tables';
import { staffPerson, type Person } from './organization-flows';
import { CreatePropertyUseCase } from '../../src/modules/properties/application/property.use-cases';
import { ListUnitsUseCase } from '../../src/modules/properties/application/unit.use-cases';
import { authorityWorld, grantedMandate, type AuthorityWorld } from './authority-flows';
import type { ApplicationHarness } from './identity-harness';
import { approve, submittedCase } from './verification-flows';

/** A described single dwelling in Accra. */
export const DWELLING: CreatePropertyRequest = {
  type: PropertyType.SingleDwelling,
  address: {
    houseNumber: '14',
    streetLine: 'Liberation Road',
    locality: 'Airport Residential Area',
    administrativeArea: 'Greater Accra',
    country: 'GH',
    nationalAddressCode: 'GA-183-8164',
  },
  coordinates: { latitude: 5.603717, longitude: -0.186964 },
  timeZone: 'Africa/Accra',
};

export interface CatalogueWorld extends AuthorityWorld {
  /** A described single dwelling the owner owns, its ownership verified. */
  readonly dwellingId: string;
  /** The dwelling's one unit. */
  readonly dwellingUnitId: string;
  /** The owner's mandate to the agency over the dwelling: sale, long-term rent and short stay. */
  readonly mandateId: string;
}

/**
 * Phase 2's authority world, plus what the catalogue needs: a described
 * property with its ownership verified, and an accepted mandate over it, so
 * the owner and the agency can each list it.
 */
export async function catalogueWorld(harness: ApplicationHarness): Promise<CatalogueWorld> {
  const world = await authorityWorld(harness);
  const dwelling = await harness.moduleRef
    .get(CreatePropertyUseCase)
    .execute(await world.owner.subject(), world.ownerOrganization, DWELLING);
  const ownershipCase = await submittedCase(
    harness,
    world.owner,
    world.ownerOrganization,
    VerificationSubjectType.PropertyAuthority,
    dwelling.id,
  );
  await approve(harness, world.officer, ownershipCase);
  const [unit] = (
    await harness.moduleRef
      .get(ListUnitsUseCase)
      .execute(await world.owner.subject(), dwelling.id, {})
  ).items;
  const mandateId = await grantedMandate(
    harness,
    { ...world, propertyId: dwelling.id },
    {
      intents: [ListingIntent.Sale, ListingIntent.LongTermRent, ListingIntent.ShortStay],
      isExclusive: false,
      // Longer than any verification in the world, so a lapse can be had alone.
      endsAt: new Date(harness.clock.nowMs() + 400 * 86_400_000),
    },
  );
  return { ...world, dwellingId: dwelling.id, dwellingUnitId: unit!.id, mandateId };
}

/** Long enough to be complete (the gate's condition 5). */
export const DESCRIPTION =
  'A bright, well-kept three-bedroom home on a quiet street, close to schools and the airport.';

export const MONTHLY_RENT: ListingPrice = {
  amount: { amountMinor: 8_500_00, currency: asCurrencyCode('GHS') },
  basis: PriceBasis.PerMonth,
};

export function moderatorOf(harness: ApplicationHarness): Promise<Person> {
  return staffPerson(harness, 'moderator@platform.test', [PlatformRole.Moderator]);
}

/** A photo through the real path: intent, upload, quarantine, scan. Returns its id. */
export async function approvedPhoto(
  harness: ApplicationHarness,
  who: Person,
  listingId: string,
  file: Buffer = jpegWithLocation(),
): Promise<string> {
  const { media, token } = await harness.moduleRef
    .get(RequestMediaUploadUseCase)
    .execute(await who.subject(), listingId, {
      contentType: ImageContentType.Jpeg,
      byteSize: file.length,
      rightsConfirmed: true,
    });
  await harness.moduleRef
    .get(ReceiveMediaUploadUseCase)
    .execute(await who.subject(), token, { buffer: file, mimetype: ImageContentType.Jpeg });
  await harness.deliverOutbox();
  return media.id;
}

/** A moderator claims and approves the listing's pending review. */
export async function approveReview(
  harness: ApplicationHarness,
  moderator: Person,
  listingId: string,
): Promise<void> {
  const [review] = await harness.dataSource.query<Array<{ id: string }>>(
    `SELECT id FROM listing_reviews WHERE listing_id = $1 AND status = 'pending'`,
    [listingId],
  );
  await harness.moduleRef
    .get(ClaimListingReviewUseCase)
    .execute(await moderator.subject(), review!.id);
  await harness.moduleRef
    .get(DecideListingReviewUseCase)
    .execute(await moderator.subject(), review!.id, { outcome: ListingReviewOutcome.Approved });
}

/**
 * A long-term rent of the dwelling, complete, with an approved photo,
 * submitted and approved by a moderator: everything the gate asks of the
 * listing itself. Returns its id, not yet published.
 */
export async function readyListing(
  harness: ApplicationHarness,
  world: CatalogueWorld,
  moderator: Person,
  as: 'owner' | 'agency',
  overrides: Partial<CreateListingRequest> = {},
): Promise<string> {
  const who = as === 'owner' ? world.owner : world.agent;
  const organizationId = as === 'owner' ? world.ownerOrganization : world.agency;
  const { listing } = await harness.moduleRef
    .get(CreateListingUseCase)
    .execute(await who.subject(), organizationId, {
      propertyId: world.dwellingId as CreateListingRequest['propertyId'],
      intent: ListingIntent.LongTermRent,
      title: 'Three-bedroom house in Airport Residential',
      description: DESCRIPTION,
      price: MONTHLY_RENT,
      ...overrides,
    });
  await approvedPhoto(harness, who, listing.id);
  await harness.moduleRef.get(SubmitListingUseCase).execute(await who.subject(), listing.id);
  await approveReview(harness, moderator, listing.id);
  return listing.id;
}

export async function publish(
  harness: ApplicationHarness,
  who: Person,
  listingId: string,
): Promise<void> {
  await harness.moduleRef.get(PublishListingUseCase).execute(await who.subject(), listingId);
}

/** Reported by `reporter`, claimed and taken down by `moderator`, through the use-cases. */
export async function takenDown(
  harness: ApplicationHarness,
  reporter: Person,
  moderator: Person,
  contentType: ModeratedContentType,
  contentId: string,
  reason = 'Misrepresents the property.',
): Promise<void> {
  await harness.moduleRef.get(ReportContentUseCase).execute(await reporter.subject(), {
    contentType,
    contentId,
    reason: ReportReason.Misleading,
  });
  const flag = await ModerationTables.flags.findOne(
    harness.dataSource.manager,
    OrganizationScope.forSystem('scheduled-sweep'),
    { contentType, contentId, status: 'open' },
  );
  await harness.moduleRef
    .get(ClaimModerationFlagUseCase)
    .execute(await moderator.subject(), flag!.id);
  await harness.moduleRef
    .get(DecideModerationFlagUseCase)
    .execute(await moderator.subject(), flag!.id, { action: ModerationAction.TakeDown, reason });
}
