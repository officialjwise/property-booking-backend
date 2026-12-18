import {
  ErrorCode,
  BookingStatus,
  EvidenceKind,
  ListingIntent,
  ListingStatus,
  OrganizationType,
  OwnerKind,
  PropertyType,
  VerificationSubjectType,
  type AgentProfileView,
  type BookingView,
  type CancellationPolicyView,
  type ConversationMessageView,
  type ConversationView,
  type CreatePropertyRequest,
  type EvidenceView,
  type HoldView,
  type ListingReviewQueueItem,
  type ListingView,
  type MandateView,
  type MediaUploadIntent,
  type MediaView,
  type OrganizationView,
  type PropertyView,
  type QuoteView,
  type RatePlanView,
  type StorefrontRevisionView,
  type StorefrontView,
  type UnitView,
  type VerificationCaseView,
} from '@officialjwise/property-booking-contracts';
import { DateTime } from 'luxon';
import type { SeedAccount } from '@/modules/identity/public';
import type { SeedPersonKey } from './seed-accounts';
import { SeedRequestError, type SeedClient, type SeedSession } from './seed-client';
import {
  AGENCY_OFFERS,
  SEED_ZONE,
  SHORT_STAYS,
  type SeedOffer,
  type SeedUnit,
} from './seed-catalogue';
import { seedPhotoBytes, type SeedPhoto } from './seed-photos';

const DAY_MS = 86_400_000;
const YEAR_MS = 365 * DAY_MS;
/** A verification or mandate closer than this to its end is renewed by a re-run. */
const RENEW_WITHIN_MS = 30 * DAY_MS;

export interface SeedWorldInput {
  readonly client: SeedClient;
  readonly accounts: Record<SeedPersonKey, SeedAccount>;
  /** Delivers every pending outbox event, as the relay does: scans, projections, notices. */
  readonly drainOutbox: () => Promise<void>;
  /** The application's clock. */
  readonly nowMs: () => number;
  readonly log: (line: string) => void;
}

export type SeedListingKey = keyof typeof SHORT_STAYS | keyof typeof AGENCY_OFFERS;

export interface SeedWorld {
  readonly hostOrganizationId: string;
  readonly agencyOrganizationId: string;
  /** Every published listing, by its key in the catalogue. */
  readonly listings: Readonly<Record<SeedListingKey, string>>;
  readonly cottageUnitId: string;
  readonly storefrontSlug: string;
  /** The guest's reservations of the cottage, by status. */
  readonly reservations: Readonly<Partial<Record<BookingStatus, readonly string[]>>>;
}

/* ----------------------------------------------------------------- content */

const HOST_ORGANIZATION = {
  type: OrganizationType.Owner,
  ownerKind: OwnerKind.Individual,
  legalName: 'Efua Asante',
  displayName: 'Efua Asante Homes',
  countryCode: 'GH',
} as const;

const AGENCY = {
  type: OrganizationType.Agency,
  legalName: 'Harbour Lane Realty Limited',
  displayName: 'Harbour Lane Realty',
  countryCode: 'GH',
} as const;

const STOREFRONT_SLUG = 'harbour-lane-realty';

/**
 * Fixed, never counted from the day the seed runs: changed licence details end
 * the licence's verification, and with it the agency's listings, so a re-run
 * must send exactly what the last one did.
 */
const LICENCE_EXPIRES_ON = '2030-12-31';

/** How far ahead each short stay's calendar is kept open, from the day the seed runs. */
const OPEN_DAYS = 180;

/**
 * Where each reservation of the cottage falls, in days from the day the seed runs, and how
 * many nights. On a shared server people book the cottage too, and a host may accept the
 * request the seed left: a stay whose nights are taken moves on a week at a time.
 */
const STAYS = {
  confirmed: { from: 21, nights: 3 },
  declined: { from: 35, nights: 2 },
  requested: { from: 49, nights: 4 },
} as const;

/** How many weeks later a stay may move, looking for nights nobody has taken. */
const LATER_WEEKS = 12;

/** One of the two Osu apartments is taken for these nights, so a search of them shows the last one. */
const LAST_ONE = { from: 14, nights: 7 } as const;

const FIRST_MESSAGES = {
  guest: 'Hello, we land at about nine in the evening. Is a late check-in all right?',
  host: 'Of course. The gate code and the key safe are in the welcome note, and I will wait up.',
} as const;

/* ------------------------------------------------------------------- world */

/**
 * The seeded world, built through the API as people would build it, and put
 * back as described whenever it is run again. Nothing is created twice: each
 * thing is found first by what names it (an organization's legal name, a
 * property's address, a listing's title), and only what is missing or
 * unfinished is done. Organizations, properties, listings and reservations
 * are never deleted, by the database's own rules, so this is how a re-run
 * replaces what it owns.
 */
export async function seedWorld(input: SeedWorldInput): Promise<SeedWorld> {
  const { client, accounts, log } = input;
  const world = new WorldBuilder(input);
  const [host, agency, officer, moderator, guest] = await Promise.all([
    client.signIn(accounts.host),
    client.signIn(accounts.agencyAdministrator),
    client.signIn(accounts.verificationOfficer),
    client.signIn(accounts.moderator),
    client.signIn(accounts.guest),
  ]);
  world.officer = officer;
  world.moderator = moderator;

  const hostOrganizationId = await world.verifiedOrganization(host, HOST_ORGANIZATION);
  const agencyOrganizationId = await world.verifiedOrganization(agency, AGENCY);
  await world.licensedAgent(agency, agencyOrganizationId);
  log(`organizations: host ${hostOrganizationId}, agency ${agencyOrganizationId}`);

  // The host owns everything. She lets her short stays herself, and has given
  // the agency a mandate over the rest. The first two properties had theirs
  // before the others existed, and an exclusive mandate covers a property
  // once, so the later ones have a mandate of their own.
  const listings = {} as Record<SeedListingKey, string>;
  let cottageUnitId = '';
  for (const [key, offer] of Object.entries(SHORT_STAYS) as Array<
    [keyof typeof SHORT_STAYS, SeedOffer]
  >) {
    const { propertyId, unitId } = await world.owned(host, hostOrganizationId, offer);
    await world.bookableUnit(host, hostOrganizationId, unitId!, offer);
    listings[key] = await world.publishedListing(host, hostOrganizationId, {
      offer,
      propertyId,
      unitId: unitId!,
    });
    if (key === 'cottage') {
      cottageUnitId = unitId!;
    }
  }

  const offers = Object.entries(AGENCY_OFFERS) as Array<[keyof typeof AGENCY_OFFERS, SeedOffer]>;
  const owned = {} as Record<
    keyof typeof AGENCY_OFFERS,
    { propertyId: string; unitId: string | null }
  >;
  for (const [key, offer] of offers) {
    owned[key] = await world.owned(host, hostOrganizationId, offer);
  }
  const { villa, townhouse, ...later } = owned;
  await world.mandate(
    host,
    agency,
    hostOrganizationId,
    agencyOrganizationId,
    [villa.propertyId, townhouse.propertyId],
    [ListingIntent.Sale, ListingIntent.LongTermRent],
  );
  await world.mandate(
    host,
    agency,
    hostOrganizationId,
    agencyOrganizationId,
    Object.values(later).map((property) => property.propertyId),
    [ListingIntent.Sale, ListingIntent.LongTermRent, ListingIntent.CommercialLease],
  );
  for (const [key, offer] of offers) {
    listings[key] = await world.publishedListing(agency, agencyOrganizationId, {
      offer,
      propertyId: owned[key].propertyId,
      // A house for sale is sold as the whole property.
      unitId: offer.intent === ListingIntent.Sale && isDwelling(offer) ? null : owned[key].unitId,
    });
  }
  log(`listings published: ${Object.keys(listings).length}`);

  await world.liveStorefront(agency, agencyOrganizationId);
  log(`storefront live: ${STOREFRONT_SLUG}`);

  const reservations = await world.reservations(guest, host, listings.cottage);
  await world.lastOneLeft(guest, host, listings.osuOneBedroom);
  await world.firstMessages(guest, host, reservations[BookingStatus.Confirmed]?.[0]);
  await world.shortlist(guest, [listings.osuOneBedroom, listings.aburiVilla, listings.laboneFlat]);
  await input.drainOutbox();
  return {
    hostOrganizationId,
    agencyOrganizationId,
    listings,
    cottageUnitId,
    storefrontSlug: STOREFRONT_SLUG,
    reservations,
  };
}

class WorldBuilder {
  officer!: SeedSession;
  moderator!: SeedSession;

  constructor(private readonly input: SeedWorldInput) {}

  private get client(): SeedClient {
    return this.input.client;
  }

  private today(days = 0): string {
    return DateTime.fromMillis(this.input.nowMs(), { zone: SEED_ZONE }).plus({ days }).toISODate()!;
  }

  /* ------------------------------------------------ organizations and trust */

  /** The administrator's organization by legal name, made if missing, its legal existence verified. */
  async verifiedOrganization(
    administrator: SeedSession,
    details: typeof HOST_ORGANIZATION | typeof AGENCY,
  ): Promise<string> {
    const mine = await this.client.all<OrganizationView>('/organizations', administrator);
    const organization =
      mine.find((candidate) => candidate.legalName === details.legalName) ??
      (await this.client.post<OrganizationView>('/organizations', administrator, details));
    await this.verified(
      administrator,
      organization.id,
      VerificationSubjectType.OrganizationLegal,
      organization.id,
      EvidenceKind.RegistrationCertificate,
    );
    return organization.id;
  }

  /** The agency's administrator recorded as a licensed agent, the licence verified. */
  async licensedAgent(agent: SeedSession, organizationId: string): Promise<void> {
    const profile = await this.client.put<AgentProfileView>(
      `/organizations/${organizationId}/agent-profiles/${agent.userId}`,
      agent,
      {
        licenceNumber: 'SEED/B/2026/0001',
        licenceClass: 'broker',
        issuingAuthority: 'Real Estate Agency Council',
        licenceExpiresOn: LICENCE_EXPIRES_ON,
      },
    );
    await this.verified(
      agent,
      organizationId,
      VerificationSubjectType.AgencyLicence,
      profile.id,
      EvidenceKind.LicenceCertificate,
    );
  }

  /**
   * A verification of `subjectId` approved and in force for at least another
   * month: an existing one is kept, an unfinished one is finished, and
   * otherwise a new case is opened, evidenced, submitted and approved.
   */
  private async verified(
    administrator: SeedSession,
    organizationId: string,
    subjectType: VerificationSubjectType,
    subjectId: string,
    evidenceKind: EvidenceKind,
  ): Promise<void> {
    const cases = (
      await this.client.all<VerificationCaseView>(
        `/verification-cases?organizationId=${organizationId}`,
        administrator,
      )
    ).filter(
      (candidate) => candidate.subjectType === subjectType && candidate.subjectId === subjectId,
    );
    const renewBy = this.input.nowMs() + RENEW_WITHIN_MS;
    if (
      cases.some(
        (candidate) =>
          candidate.status === 'approved' &&
          (candidate.validUntil === null || Date.parse(candidate.validUntil) > renewBy),
      )
    ) {
      return;
    }
    let open = cases.find((candidate) =>
      ['draft', 'submitted', 'in_review'].includes(candidate.status),
    );
    open ??= await this.client.post<VerificationCaseView>('/verification-cases', administrator, {
      organizationId,
      subjectType,
      subjectId,
    });
    if (open.status === 'draft') {
      const evidence = await this.client.all<EvidenceView>(
        `/verification-cases/${open.id}/evidence`,
        administrator,
      );
      if (evidence.length === 0) {
        await this.client.upload(
          `/verification-cases/${open.id}/evidence`,
          administrator,
          syntheticPdf(subjectType),
          {
            kind: evidenceKind,
          },
        );
      }
      await this.client.post(`/verification-cases/${open.id}/submissions`, administrator);
      await this.input.drainOutbox(); // the evidence is scanned
    }
    await this.claim(`/verification-cases/${open.id}/claims`, this.officer);
    await this.client.post(`/verification-cases/${open.id}/decisions`, this.officer, {
      outcome: 'approved',
      reason: 'Synthetic seed documents, examined and consistent.',
      level: 'documents_examined',
      validUntil: new Date(this.input.nowMs() + YEAR_MS).toISOString(),
    });
    await this.input.drainOutbox(); // an organization's legal approval makes it active
  }

  /** Claims a queue item, or carries on if this person already holds the claim. */
  private async claim(path: string, as: SeedSession): Promise<void> {
    try {
      await this.client.post(path, as);
    } catch (error) {
      if (!(error instanceof SeedRequestError && error.status === 409)) {
        throw error;
      }
    }
  }

  /* -------------------------------------------------------------- property */

  /** The offer's property and unit, made if missing, the ownership verified. */
  async owned(
    owner: SeedSession,
    organizationId: string,
    offer: SeedOffer,
  ): Promise<{ propertyId: string; unitId: string | null }> {
    const propertyId = await this.ownedProperty(owner, organizationId, offer.property);
    return {
      propertyId,
      unitId:
        offer.unit === null
          ? null
          : await this.unit(owner, propertyId, offer.unit, isDwelling(offer)),
    };
  }

  /** A property of the organization at this address, made if missing, its ownership verified. */
  private async ownedProperty(
    owner: SeedSession,
    organizationId: string,
    details: CreatePropertyRequest,
  ): Promise<string> {
    const properties = await this.client.all<PropertyView>(
      `/organizations/${organizationId}/properties`,
      owner,
    );
    const property =
      properties.find(
        (candidate) =>
          candidate.archivedAt === null &&
          candidate.address?.streetLine === details.address.streetLine &&
          candidate.address?.houseNumber === details.address.houseNumber,
      ) ??
      (await this.client.post<PropertyView>(
        `/organizations/${organizationId}/properties`,
        owner,
        details,
      ));
    await this.verified(
      owner,
      organizationId,
      VerificationSubjectType.PropertyAuthority,
      property.id,
      EvidenceKind.TitleDocument,
    );
    return property.id;
  }

  /** The property's unit with this reference, or a single dwelling's one unit, as described. */
  private async unit(
    owner: SeedSession,
    propertyId: string,
    { reference, type, capacity, ...details }: SeedUnit,
    isOnlyUnit: boolean,
  ): Promise<string> {
    const units = await this.client.all<UnitView>(`/properties/${propertyId}/units`, owner);
    // A single dwelling has exactly one unit, made with it.
    const existing = isOnlyUnit ? units[0] : units.find((unit) => unit.reference === reference);
    if (existing) {
      await this.client.patch(`/units/${existing.id}`, owner, details);
      return existing.id;
    }
    const created = await this.client.post<UnitView>(`/properties/${propertyId}/units`, owner, {
      reference,
      type,
      capacity,
      ...details,
    });
    return created.id;
  }

  /**
   * The owner's active mandate to the agency over `propertyIds`, for
   * `intents`, with at least a month left: kept if it exists, otherwise
   * granted and accepted.
   */
  async mandate(
    owner: SeedSession,
    agency: SeedSession,
    ownerOrganizationId: string,
    agencyOrganizationId: string,
    propertyIds: readonly string[],
    intents: readonly ListingIntent[],
  ): Promise<void> {
    const mandates = await this.client.all<MandateView>(
      `/mandates?organizationId=${ownerOrganizationId}`,
      owner,
    );
    const renewBy = this.input.nowMs() + RENEW_WITHIN_MS;
    const covers = (mandate: MandateView) =>
      mandate.grantingOrganizationId === ownerOrganizationId &&
      mandate.receivingOrganizationId === agencyOrganizationId &&
      propertyIds.every((id) => (mandate.propertyIds as readonly string[]).includes(id)) &&
      intents.every((intent) => mandate.intents.includes(intent)) &&
      Date.parse(mandate.current.endsAt) > renewBy;
    if (mandates.some((mandate) => mandate.status === 'active' && covers(mandate))) {
      return;
    }
    const pending =
      mandates.find((mandate) => mandate.status === 'draft' && covers(mandate)) ??
      (await this.client.post<{ mandate: MandateView } | MandateView>('/mandates', owner, {
        grantingOrganizationId: ownerOrganizationId,
        receivingOrganizationId: agencyOrganizationId,
        propertyIds,
        intents,
        isExclusive: true,
        startsAt: new Date(this.input.nowMs()).toISOString(),
        endsAt: new Date(this.input.nowMs() + YEAR_MS).toISOString(),
        commission: { basis: 'percentage', rateBasisPoints: 250 },
      }));
    const mandateId = 'mandate' in pending ? pending.mandate.id : pending.id;
    await this.client.post(`/mandates/${mandateId}/acceptances`, agency);
  }

  /* ------------------------------------------------------------ short stay */

  /** The unit priced by a plan under a flexible policy, and open for the next 180 nights. */
  async bookableUnit(
    host: SeedSession,
    organizationId: string,
    unitId: string,
    offer: SeedOffer,
  ): Promise<void> {
    const policies = await this.client.all<CancellationPolicyView>(
      `/organizations/${organizationId}/cancellation-policies`,
      host,
    );
    const policy =
      policies.find((candidate) => candidate.name === 'Flexible') ??
      (await this.client.post<CancellationPolicyView>(
        `/organizations/${organizationId}/cancellation-policies`,
        host,
        {
          name: 'Flexible',
          text:
            'Cancel at least 14 days before arrival for a full refund, or at least 3 days ' +
            'before arrival for half. After that nothing is refunded.',
          tiers: [
            { daysBeforeArrival: 14, refundPercent: 100 },
            { daysBeforeArrival: 3, refundPercent: 50 },
          ],
        },
      ));
    const plans = await this.client.all<RatePlanView>(`/units/${unitId}/rate-plans`, host);
    if (!plans.some((plan) => plan.name === 'Standard' && plan.status === 'active')) {
      await this.client.post(`/units/${unitId}/rate-plans`, host, {
        name: 'Standard',
        currency: 'GHS',
        baseAmountMinor: offer.amountMinor,
        occupancyBasis: 'per_unit',
        cancellationPolicyId: policy.id,
        activeFrom: this.today(),
        activeUntil: null,
        overrides: [],
        charges: [
          {
            code: 'cleaning',
            label: 'Cleaning',
            basis: 'per_stay',
            amountMinor: offer.cleaningMinor,
            basisPoints: null,
          },
        ],
      });
    }
    await this.client.put(
      `/units/${unitId}/availability`,
      host,
      {
        from: this.today(),
        until: this.today(OPEN_DAYS),
        open: true,
        minStay: null,
        maxStay: null,
        closedToArrival: false,
        closedToDeparture: false,
      },
      true,
    );
  }

  /* --------------------------------------------------------------- listing */

  /**
   * The organization's listing with this title, published with its photos:
   * drafted if missing, submitted, reviewed by the moderator and published
   * through the gate, from wherever a previous run left it.
   */
  async publishedListing(
    lister: SeedSession,
    organizationId: string,
    listed: {
      readonly offer: SeedOffer;
      readonly propertyId: string;
      readonly unitId: string | null;
    },
  ): Promise<string> {
    const { offer, propertyId, unitId } = listed;
    const listings = await this.client.all<ListingView>(
      `/organizations/${organizationId}/listings`,
      lister,
    );
    let listing =
      listings.find(
        (candidate) =>
          candidate.title === offer.title &&
          ![ListingStatus.Withdrawn, ListingStatus.Archived, ListingStatus.LetOrSold].includes(
            candidate.status as never,
          ),
      ) ??
      (await this.client.post<ListingView>(`/organizations/${organizationId}/listings`, lister, {
        propertyId,
        ...(unitId !== null && { unitId }),
        intent: offer.intent,
        title: offer.title,
        description: offer.description,
        price: {
          amount: { amountMinor: offer.amountMinor, currency: 'GHS' },
          basis: offer.basis,
        },
      }));
    await this.photographed(lister, listing.id, offer.photos);
    if (listing.status === ListingStatus.Published) {
      return listing.id;
    }

    listing = await this.client.get<ListingView>(`/listings/${listing.id}`, lister);
    if (listing.status === ListingStatus.Draft) {
      await this.client.post(`/listings/${listing.id}/submissions`, lister);
      await this.input.drainOutbox();
    }
    const queue = await this.client.all<ListingReviewQueueItem>('/listing-reviews', this.moderator);
    const review = queue.find((item) => item.listingId === listing.id && item.status === 'pending');
    if (review) {
      await this.claim(`/listing-reviews/${review.reviewId}/claims`, this.moderator);
      await this.client.post(`/listing-reviews/${review.reviewId}/decisions`, this.moderator, {
        outcome: 'approved',
      });
      await this.input.drainOutbox();
    }
    await this.client.post(`/listings/${listing.id}/publications`, lister);
    await this.input.drainOutbox(); // the search index and the map
    return listing.id;
  }

  /**
   * The listing with each of `photos` approved on it, known by caption. A
   * photo without a caption is the picture an earlier seed drew, and goes
   * once the photographs have taken its place: a published listing is never
   * left without one.
   */
  private async photographed(
    lister: SeedSession,
    listingId: string,
    photos: readonly SeedPhoto[],
  ): Promise<void> {
    const live = (await this.client.all<MediaView>(`/listings/${listingId}/media`, lister)).filter(
      (item) =>
        item.removedAt === null && item.status !== 'rejected' && item.status !== 'awaiting_upload',
    );
    const missing = photos.filter((photo) => !live.some((item) => item.caption === photo.caption));
    for (const photo of missing) {
      const bytes = seedPhotoBytes(photo);
      const intent = await this.client.post<MediaUploadIntent>(
        `/listings/${listingId}/media`,
        lister,
        {
          contentType: 'image/jpeg',
          byteSize: bytes.length,
          caption: photo.caption,
          rightsConfirmed: true,
        },
      );
      await this.client.upload(intent.upload.url, lister, {
        bytes,
        filename: `${photo.file}.jpg`,
        contentType: 'image/jpeg',
      });
      await this.input.drainOutbox(); // the photo is scanned
    }
    for (const drawn of live.filter((item) => item.caption === null)) {
      await this.client.delete(`/media/${drawn.id}`, lister);
    }
  }

  /* ------------------------------------------------------------ storefront */

  /** The agency's storefront at its slug, with content the moderator approved. */
  async liveStorefront(administrator: SeedSession, organizationId: string): Promise<void> {
    const path = `/organizations/${organizationId}/storefront`;
    let storefront: StorefrontView;
    try {
      storefront = await this.client.get<StorefrontView>(path, administrator);
    } catch (error) {
      if (!(error instanceof SeedRequestError && error.status === 404)) {
        throw error;
      }
      storefront = await this.client.post<StorefrontView>(path, administrator, {
        slug: STOREFRONT_SLUG,
      });
    }
    if (storefront.approvedRevision !== null) {
      return;
    }
    const pending =
      storefront.pendingRevision ??
      (await this.client.post<StorefrontRevisionView>(`${path}/revisions`, administrator, {
        tagline: 'Homes to buy and rent across Greater Accra',
        about:
          'We sell and let family homes in East Legon, Cantonments and Airport Residential, ' +
          'with viewings on weekdays and Saturdays. Synthetic storefront for testing.',
        accentColour: '#1f6feb',
        logoAssetId: null,
        bannerAssetId: null,
      }));
    await this.client.post(`/storefront-revisions/${pending.id}/decisions`, this.moderator, {
      outcome: 'approved',
      reason: 'Meets the content standard.',
    });
    await this.input.drainOutbox();
  }

  /* ---------------------------------------------------------- reservations */

  /**
   * The guest's reservations of the cottage: one the host accepted, one she
   * declined, and one waiting for her answer. A request she leaves unanswered
   * expires after the response window, by the sweeper; a re-run after that
   * finds it expired and makes a new request, so from the second day every
   * state is there.
   */
  async reservations(
    guest: SeedSession,
    host: SeedSession,
    listingId: string,
  ): Promise<Partial<Record<BookingStatus, string[]>>> {
    const mine = async () =>
      (await this.client.all<BookingView>('/me/bookings', guest)).filter(
        (booking) => booking.listingId === listingId,
      );
    const has = async (...statuses: BookingStatus[]) =>
      (await mine()).some((booking) => statuses.includes(booking.status));

    if (!(await has(BookingStatus.Confirmed, BookingStatus.InStay, BookingStatus.Completed))) {
      const booking = await this.request(guest, listingId, STAYS.confirmed);
      await this.decide(host, booking, { decision: 'accept' });
    }
    if (!(await has(BookingStatus.Declined))) {
      const booking = await this.request(guest, listingId, STAYS.declined);
      await this.decide(host, booking, {
        decision: 'decline',
        reason: 'The cottage is being repainted that week.',
      });
    }
    if (!(await has(BookingStatus.Requested))) {
      await this.request(guest, listingId, STAYS.requested);
    }

    const byStatus: Partial<Record<BookingStatus, string[]>> = {};
    for (const booking of await mine()) {
      (byStatus[booking.status] ??= []).push(booking.id);
    }
    return byStatus;
  }

  /** An accepted reservation of one of the two identical apartments, made again once it has ended. */
  async lastOneLeft(guest: SeedSession, host: SeedSession, listingId: string): Promise<void> {
    const taken = (await this.client.all<BookingView>('/me/bookings', guest)).some(
      (booking) =>
        booking.listingId === listingId &&
        booking.status === BookingStatus.Confirmed &&
        booking.departure > this.today(),
    );
    if (!taken) {
      const booking = await this.request(guest, listingId, LAST_ONE);
      await this.decide(host, booking, { decision: 'accept' });
    }
  }

  /** A first exchange about the reservation the host accepted, in its conversation. */
  async firstMessages(guest: SeedSession, host: SeedSession, bookingId?: string): Promise<void> {
    if (bookingId === undefined) {
      return; // the accepted stay has begun or ended, with its messages
    }
    const conversation = await this.client.post<ConversationView>(
      `/bookings/${bookingId}/conversations`,
      guest,
    );
    const path = `/conversations/${conversation.id}/messages`;
    const sent = await this.client.all<ConversationMessageView>(path, guest);
    if (sent.length === 0) {
      await this.client.post(path, guest, { body: FIRST_MESSAGES.guest });
      await this.client.post(path, host, { body: FIRST_MESSAGES.host });
    }
  }

  /** The guest's shortlist. Saving a listing already saved changes nothing. */
  async shortlist(guest: SeedSession, listingIds: readonly string[]): Promise<void> {
    for (const listingId of listingIds) {
      await this.client.put(`/me/saved-listings/${listingId}`, guest, undefined);
    }
  }

  /**
   * Quote, hold and request, as the guest does from the listing page: on the
   * stay's own nights, or the first week after them that nobody has taken.
   */
  private async request(
    guest: SeedSession,
    listingId: string,
    stay: { readonly from: number; readonly nights: number },
  ): Promise<BookingView> {
    let quote: QuoteView | null = null;
    for (let week = 0; quote === null; week += 1) {
      const from = stay.from + week * 7;
      try {
        quote = await this.client.post<QuoteView>('/stay-quotes', guest, {
          listingId,
          arrival: this.today(from),
          departure: this.today(from + stay.nights),
          guests: 2,
        });
      } catch (error) {
        const taken =
          error instanceof SeedRequestError && error.code === ErrorCode.UNIT_UNAVAILABLE;
        if (!taken || week === LATER_WEEKS) {
          throw error;
        }
      }
    }
    const hold = await this.client.post<HoldView>(
      '/stay-holds',
      guest,
      { quoteId: quote.id },
      true,
    );
    return this.client.post<BookingView>(
      '/bookings',
      guest,
      { holdId: hold.id, acknowledgedTotal: quote.price.total },
      true,
    );
  }

  private async decide(
    host: SeedSession,
    booking: BookingView,
    answer: { decision: 'accept' } | { decision: 'decline'; reason: string },
  ): Promise<void> {
    await this.input.drainOutbox(); // the request reaches the host's front desk
    await this.client.post(
      `/bookings/${booking.id}/decisions`,
      host,
      { expectedVersion: booking.version, ...answer },
      true,
    );
  }
}

function isDwelling(offer: SeedOffer): boolean {
  return offer.property.type === PropertyType.SingleDwelling;
}

/** A tiny PDF the scanner accepts, saying what it stands for and that it is not real. */
function syntheticPdf(subjectType: VerificationSubjectType) {
  return {
    bytes: Buffer.from(
      `%PDF-1.4\n% Synthetic seed evidence: ${subjectType}. Not a real document.\n%%EOF\n`,
      'latin1',
    ),
    filename: `seed-${subjectType}.pdf`,
    contentType: 'application/pdf',
  };
}
