import {
  EnquiryChannel,
  ListingIntent,
  PriceBasis,
  asCurrencyCode,
} from '@officialjwise/property-booking-contracts';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import {
  CreateEnquiryUseCase,
  type EnquiryRecord,
} from '../../src/modules/leads/application/enquiry.use-cases';
import {
  catalogueWorld,
  moderatorOf,
  publish,
  readyListing,
  type CatalogueWorld,
} from './catalogue-flows';
import type { ApplicationHarness } from './identity-harness';
import { person, type Person } from './organization-flows';

export interface LeadWorld extends CatalogueWorld {
  readonly moderator: Person;
  /** A published long-term rent of the dwelling, listed by the agency with its agent. */
  readonly rentListingId: string;
  /** A published sale of the dwelling, listed by the agency with its agent. */
  readonly saleListingId: string;
  /** Someone looking: a verified account with no organization. */
  readonly seeker: Person;
}

/** The catalogue world with two published agency listings and a person to ask about them. */
export async function leadWorld(harness: ApplicationHarness): Promise<LeadWorld> {
  const world = await catalogueWorld(harness);
  const moderator = await moderatorOf(harness);
  const rentListingId = await readyListing(harness, world, moderator, 'agency');
  await publish(harness, world.agent, rentListingId);
  const saleListingId = await readyListing(harness, world, moderator, 'agency', {
    intent: ListingIntent.Sale,
    title: 'Three-bedroom house for sale in Airport Residential',
    price: {
      amount: { amountMinor: 2_450_000_00, currency: asCurrencyCode('GHS') },
      basis: PriceBasis.TotalSalePrice,
    },
  });
  await publish(harness, world.agent, saleListingId);
  const seeker = await person(harness, 'seeker@public.test');
  return { ...world, moderator, rentListingId, saleListingId, seeker };
}

/**
 * An enquiry through the use-case. Pass a subject read earlier when the
 * clock has moved past the person's access token.
 */
export async function enquire(
  harness: ApplicationHarness,
  who: Person | UserSubject,
  listingId: string,
  message = 'Is the house still available, and could I see it next week?',
): Promise<EnquiryRecord> {
  const subject = 'subject' in who ? await who.subject() : who;
  return harness.moduleRef.get(CreateEnquiryUseCase).execute(subject, {
    listingId,
    message,
    channel: EnquiryChannel.Web,
    referralCode: null,
  });
}

/** The lead an enquiry opened or joined. */
export async function leadOf(harness: ApplicationHarness, enquiry: EnquiryRecord): Promise<string> {
  const [row] = await harness.dataSource.query<Array<{ lead_id: string }>>(
    `SELECT lead_id FROM enquiries WHERE id = $1`,
    [enquiry.enquiry.id],
  );
  return row!.lead_id;
}
