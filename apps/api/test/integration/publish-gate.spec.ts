import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ErrorCode,
  ListingIntent,
  ListingReviewStatus,
  ListingStatus,
  ListingWithdrawalCause,
  PlatformRole,
  PriceBasis,
  PublishCondition,
  VerificationSubjectType,
  asCurrencyCode,
} from '@officialjwise/property-booking-contracts';
import {
  ListingEligibilitySweep,
  ListingExpiryJob,
} from '../../src/modules/listings/application/listing-jobs';
import {
  ArchiveListingUseCase,
  CompleteListingUseCase,
  CreateListingUseCase,
  ListListingRevisionsUseCase,
  SubmitListingUseCase,
  UpdateListingUseCase,
  WithdrawListingUseCase,
} from '../../src/modules/listings/application/listing.use-cases';
import { MandateExpiryJob } from '../../src/modules/mandates/application/mandate-jobs';
import { RevokeMandateUseCase } from '../../src/modules/mandates/application/mandate.use-cases';
import { RemoveMediaUseCase } from '../../src/modules/media/application/media.use-cases';
import { SuspendOrganizationUseCase } from '../../src/modules/organizations/application/organizations/organization-status-changer';
import {
  ArchivePropertyUseCase,
  UpdatePropertyUseCase,
} from '../../src/modules/properties/application/property.use-cases';
import { UpdateUnitUseCase } from '../../src/modules/properties/application/unit.use-cases';
import { ApprovalEnder } from '../../src/modules/verification/application/verification-queries';
import { truncateAll } from '../database-harness';
import {
  DESCRIPTION,
  approveReview,
  approvedPhoto,
  catalogueWorld,
  moderatorOf,
  publish,
  readyListing,
  type CatalogueWorld,
} from '../support/catalogue-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { staffPerson, type Person } from '../support/organization-flows';

const DAY_MS = 86_400_000;

/**
 * PROP-016, PROP-020 to PROP-024, INV-D1, INV-D2 (its listing half), INV-D5:
 * the publish gate, what it relies on, and what happens when a condition it
 * relied on is lost.
 */
describe('the publish gate (PROP-020 to PROP-024, INV-D1, INV-D2, INV-D5)', () => {
  let harness: ApplicationHarness;
  let world: CatalogueWorld;
  let moderator: Person;
  let support: Person;

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const row = async (listingId: string) =>
    (
      await query<
        Array<{
          status: string;
          withdrawal_cause: string | null;
          withdrawal_reason: string | null;
          content_version: number;
        }>
      >(
        `SELECT status, withdrawal_cause, withdrawal_reason, content_version FROM listings WHERE id = $1`,
        [listingId],
      )
    )[0]!;
  const refusal = async (who: Person, listingId: string) => {
    try {
      await publish(harness, who, listingId);
    } catch (error) {
      return error as { code: string; unmetConditions?: string[]; details?: unknown[] };
    }
    throw new Error('The gate published a listing it should have refused');
  };
  const endApproval = (subjectType: VerificationSubjectType, subjectId: string) =>
    harness.dataSource.transaction((manager) =>
      use(ApprovalEnder).endApprovalsOf(manager, subjectType, subjectId, 'Ended for the test', {
        type: 'system',
        id: null,
      }),
    );
  const withdrawalNotices = async (organizationId: string) =>
    (
      await query<Array<{ count: number }>>(
        `SELECT count(*)::int AS count FROM organization_notices
          WHERE organization_id = $1 AND kind = 'listing_withdrawn'`,
        [organizationId],
      )
    )[0]!.count;

  beforeAll(async () => {
    harness = await bootApplication();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set('2026-06-01T09:00:00.000Z');
    world = await catalogueWorld(harness);
    moderator = await moderatorOf(harness);
    support = await staffPerson(harness, 'support@platform.test', [PlatformRole.SupportAgent]);
  });

  afterAll(async () => {
    await harness.close();
  });

  it('publishes when every condition holds, and records what it relied on (INV-D1, PROP-020)', async () => {
    const owned = await readyListing(harness, world, moderator, 'owner');
    await publish(harness, world.owner, owned);
    const mandated = await readyListing(harness, world, moderator, 'agency');
    await publish(harness, world.agent, mandated);

    expect((await row(owned)).status).toBe(ListingStatus.Published);
    const publications = await query<
      Array<{
        listing_id: string;
        authority_basis: string;
        mandate_id: string | null;
        expires_at: Date;
      }>
    >(
      `SELECT listing_id, authority_basis, mandate_id, expires_at FROM listing_publications ORDER BY published_at, id`,
    );
    expect(publications).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          listing_id: owned,
          authority_basis: 'ownership',
          mandate_id: null,
        }),
        expect.objectContaining({
          listing_id: mandated,
          authority_basis: 'mandate',
          mandate_id: world.mandateId,
        }),
      ]),
    );
    // PROP-024: entering publication is announced for search and feeds.
    const announced = await query<Array<{ event_type: string; aggregate_id: string }>>(
      `SELECT event_type, aggregate_id FROM outbox_events WHERE event_type LIKE 'listing.%'`,
    );
    expect(announced).toEqual(
      expect.arrayContaining([
        { event_type: 'listing.published', aggregate_id: owned },
        { event_type: 'listing.published', aggregate_id: mandated },
      ]),
    );
    // PROP-016: a publication lasts the configured period.
    expect(publications[0]!.expires_at.getTime() - harness.clock.nowMs()).toBe(90 * DAY_MS);
  });

  describe('refuses publication with exactly the unmet condition, each in isolation (PROP-021, INV-D1)', () => {
    it('organization_active', async () => {
      const listing = await readyListing(harness, world, moderator, 'agency');
      await use(SuspendOrganizationUseCase).execute(
        await support.subject(),
        world.agency,
        'Suspended for the test',
      );
      expect(await refusal(world.agent, listing)).toMatchObject({
        code: ErrorCode.PUBLISH_GATE_FAILED,
        unmetConditions: [PublishCondition.OrganizationActive],
      });
    });

    it('organization_verified', async () => {
      const listing = await readyListing(harness, world, moderator, 'agency');
      await endApproval(VerificationSubjectType.OrganizationLegal, world.agency);
      expect(await refusal(world.agent, listing)).toMatchObject({
        unmetConditions: [PublishCondition.OrganizationVerified],
      });
    });

    it('licence_valid', async () => {
      const listing = await readyListing(harness, world, moderator, 'agency');
      await endApproval(VerificationSubjectType.AgencyLicence, world.agentProfileId);
      expect(await refusal(world.agent, listing)).toMatchObject({
        unmetConditions: [PublishCondition.LicenceValid],
      });
    });

    it('authority_held', async () => {
      const listing = await readyListing(harness, world, moderator, 'agency');
      await use(RevokeMandateUseCase).execute(
        await world.owner.subject(),
        world.mandateId,
        'Revoked for the test',
      );
      expect(await refusal(world.agent, listing)).toMatchObject({
        unmetConditions: [PublishCondition.AuthorityHeld],
      });
    });

    it('listing_complete, naming what it lacks', async () => {
      const listing = await readyListing(harness, world, moderator, 'owner', {
        description: 'Too short to say anything.',
      });
      expect(await refusal(world.owner, listing)).toMatchObject({
        unmetConditions: [PublishCondition.ListingComplete],
        details: [expect.objectContaining({ rule: 'description' })],
      });
    });

    it('media_approved', async () => {
      const { listing } = await use(CreateListingUseCase).execute(
        await world.owner.subject(),
        world.ownerOrganization,
        {
          propertyId: world.dwellingId as never,
          intent: ListingIntent.LongTermRent,
          title: 'No photo yet',
          description: DESCRIPTION,
          price: {
            amount: { amountMinor: 8_500_00, currency: asCurrencyCode('GHS') },
            basis: PriceBasis.PerMonth,
          },
        },
      );
      await use(SubmitListingUseCase).execute(await world.owner.subject(), listing.id);
      await approveReview(harness, moderator, listing.id);
      expect(await refusal(world.owner, listing.id)).toMatchObject({
        unmetConditions: [PublishCondition.MediaApproved],
      });
    });

    it('review_passed, for a version no moderator has seen', async () => {
      const listing = await readyListing(harness, world, moderator, 'owner');
      await publish(harness, world.owner, listing);
      await use(WithdrawListingUseCase).execute(await world.owner.subject(), listing, {
        reason: 'Rewording it',
      });
      await use(UpdateListingUseCase).execute(await world.owner.subject(), listing, {
        description: `${DESCRIPTION} Newly repainted throughout.`,
      });
      expect(await refusal(world.owner, listing)).toMatchObject({
        unmetConditions: [PublishCondition.ReviewPassed],
      });
    });

    it('short_stay_bookable, which fails closed until rate plans and availability exist (PROP-018)', async () => {
      await use(UpdateUnitUseCase).execute(await world.owner.subject(), world.dwellingUnitId, {
        maxOccupancy: 4,
      });
      const listing = await readyListing(harness, world, moderator, 'owner', {
        intent: ListingIntent.ShortStay,
        price: {
          amount: { amountMinor: 650_00, currency: asCurrencyCode('GHS') },
          basis: PriceBasis.PerNight,
        },
      });
      expect(await refusal(world.owner, listing)).toMatchObject({
        unmetConditions: [PublishCondition.ShortStayBookable],
      });
    });

    it('lists every unmet condition at once, never only the first', async () => {
      const { listing } = await use(CreateListingUseCase).execute(
        await world.agent.subject(),
        world.agency,
        {
          propertyId: world.dwellingId as never,
          intent: ListingIntent.LongTermRent,
          title: 'Several things wrong',
          description: 'Short.',
          price: {
            amount: { amountMinor: 8_500_00, currency: asCurrencyCode('GHS') },
            basis: PriceBasis.PerMonth,
          },
        },
      );
      await use(SubmitListingUseCase).execute(await world.agent.subject(), listing.id);
      await approveReview(harness, moderator, listing.id);
      await use(RevokeMandateUseCase).execute(
        await world.owner.subject(),
        world.mandateId,
        'Revoked',
      );
      const refused = await refusal(world.agent, listing.id);
      expect([...(refused.unmetConditions ?? [])].sort()).toEqual(
        [
          PublishCondition.AuthorityHeld,
          PublishCondition.ListingComplete,
          PublishCondition.MediaApproved,
        ].sort(),
      );
      const [audit] = await query<Array<{ metadata: { unmetConditions: string[] } }>>(
        `SELECT metadata FROM audit_events WHERE action = 'listing.publication_refused' AND target_id = $1`,
        [listing.id],
      );
      expect(audit?.metadata.unmetConditions).toHaveLength(3);
    });
  });

  describe('withdraws a published listing when a condition is lost (PROP-022, INV-D2, INV-D3)', () => {
    let listing: string;

    beforeEach(async () => {
      listing = await readyListing(harness, world, moderator, 'agency');
      await publish(harness, world.agent, listing);
    });

    const expectWithdrawn = async (cause: string, reason: RegExp) => {
      const current = await row(listing);
      expect(current.status).toBe(ListingStatus.Withdrawn);
      expect(current.withdrawal_cause).toBe(cause);
      expect(current.withdrawal_reason).toMatch(reason);
      expect(await withdrawalNotices(world.agency)).toBe(1);
    };

    it('when the mandate is revoked, once the event is delivered', async () => {
      await use(RevokeMandateUseCase).execute(
        await world.owner.subject(),
        world.mandateId,
        'The owner chose another agency',
      );
      expect((await row(listing)).status).toBe(ListingStatus.Published);
      await harness.deliverOutbox();
      await expectWithdrawn(
        ListingWithdrawalCause.GateFailure,
        /mandate ended.*another agency.*authority_held/i,
      );
      // A second delivery changes nothing and tells nobody twice.
      await harness.deliverOutbox();
      expect(await withdrawalNotices(world.agency)).toBe(1);
    });

    it('when the mandate expires', async () => {
      harness.clock.advanceDays(401);
      await use(MandateExpiryJob).run();
      await harness.deliverOutbox();
      expect((await row(listing)).status).toBe(ListingStatus.Withdrawn);
      expect((await row(listing)).withdrawal_reason).toMatch(/mandate ended/i);
    });

    it('when the licence verification ends', async () => {
      await endApproval(VerificationSubjectType.AgencyLicence, world.agentProfileId);
      await harness.deliverOutbox();
      await expectWithdrawn(ListingWithdrawalCause.GateFailure, /licence_valid/);
    });

    it('when the organization is suspended', async () => {
      await use(SuspendOrganizationUseCase).execute(
        await support.subject(),
        world.agency,
        'Complaints under investigation',
      );
      await harness.deliverOutbox();
      await expectWithdrawn(ListingWithdrawalCause.GateFailure, /suspended.*organization_active/i);
    });

    it('when its last approved photo is removed', async () => {
      const [media] = await query<Array<{ id: string }>>(
        `SELECT id FROM media_items WHERE listing_id = $1`,
        [listing],
      );
      await use(RemoveMediaUseCase).execute(await world.agent.subject(), media!.id);
      await expectWithdrawn(ListingWithdrawalCause.GateFailure, /no approved media/i);
      // PROP-014: the media set changed while it was published, so a revision records it.
      const [revision] = await query<Array<{ changed: string[]; previous: unknown }>>(
        `SELECT changed, previous FROM listing_revisions WHERE listing_id = $1`,
        [listing],
      );
      expect(revision).toEqual({ changed: ['media'], previous: { approvedMedia: 1 } });
    });

    it('when a lapse no event announces is found by the sweep, whose run is recorded', async () => {
      // The licence approval runs out by date; nothing has announced it yet.
      harness.clock.advanceDays(201);
      const run = await use(ListingEligibilitySweep).run();
      expect(run).toMatchObject({ outcome: 'succeeded', examined: 1, affected: 1 });
      await expectWithdrawn(ListingWithdrawalCause.GateFailure, /licence_valid/);
      const [recorded] = await query<Array<{ job: string; affected: number }>>(
        `SELECT job, affected FROM job_runs WHERE id = $1`,
        [run.id],
      );
      expect(recorded).toEqual({ job: 'listing-eligibility', affected: 1 });
    });

    it('leaves a listing that still qualifies, such as the owner’s own', async () => {
      const owned = await readyListing(harness, world, moderator, 'owner');
      await publish(harness, world.owner, owned);
      await use(RevokeMandateUseCase).execute(
        await world.owner.subject(),
        world.mandateId,
        'Ended',
      );
      await harness.deliverOutbox();
      expect((await row(owned)).status).toBe(ListingStatus.Published);
      expect((await row(listing)).status).toBe(ListingStatus.Withdrawn);
    });

    it('restores it through the gate without re-entering anything (PROP-023)', async () => {
      await use(WithdrawListingUseCase).execute(await world.agent.subject(), listing, {
        reason: 'Holding it for a week',
      });
      const before = await row(listing);
      await publish(harness, world.agent, listing);
      const after = await row(listing);
      expect(after).toMatchObject({
        status: ListingStatus.Published,
        withdrawal_cause: null,
        content_version: before.content_version,
      });
    });
  });

  it('marks a published listing let, announces it has left publication, and archives it after (PROP-019, PROP-024)', async () => {
    const listing = await readyListing(harness, world, moderator, 'owner');
    await publish(harness, world.owner, listing);
    await use(CompleteListingUseCase).execute(await world.owner.subject(), listing, {
      outcome: 'let',
    });
    expect((await row(listing)).status).toBe(ListingStatus.LetOrSold);
    const [left] = await query<Array<{ payload: { status: string } }>>(
      `SELECT payload FROM outbox_events WHERE event_type = 'listing.unpublished' AND aggregate_id = $1`,
      [listing],
    );
    expect(left?.payload.status).toBe(ListingStatus.LetOrSold);
    await use(ArchiveListingUseCase).execute(await world.owner.subject(), listing);
    expect((await row(listing)).status).toBe(ListingStatus.Archived);
  });

  it('archives a property that carried a listing rather than deleting it, and withdraws the listing (PROP-009)', async () => {
    const listing = await readyListing(harness, world, moderator, 'owner');
    await publish(harness, world.owner, listing);
    await use(ArchivePropertyUseCase).execute(await world.owner.subject(), world.dwellingId);
    expect(await row(listing)).toMatchObject({
      status: ListingStatus.Withdrawn,
      withdrawal_cause: ListingWithdrawalCause.PropertyArchived,
    });
    const [property] = await query<Array<{ archived_at: Date | null }>>(
      `SELECT archived_at FROM properties WHERE id = $1`,
      [world.dwellingId],
    );
    expect(property?.archived_at).not.toBeNull();
    await expect(
      query(`DELETE FROM properties WHERE id = $1`, [world.dwellingId]),
    ).rejects.toThrow();
  });

  it('expires a publication at the end of its period, with a warning first (PROP-016)', async () => {
    const listing = await readyListing(harness, world, moderator, 'owner');
    await publish(harness, world.owner, listing);
    const kinds = async () =>
      (
        await query<Array<{ kind: string }>>(
          `SELECT kind FROM organization_notices WHERE organization_id = $1 AND kind LIKE 'listing_expir%' ORDER BY created_at`,
          [world.ownerOrganization],
        )
      ).map((notice) => notice.kind);

    harness.clock.advanceDays(84);
    await use(ListingExpiryJob).run();
    await use(ListingExpiryJob).run();
    expect((await row(listing)).status).toBe(ListingStatus.Published);
    expect(await kinds()).toEqual(['listing_expiring']);

    harness.clock.advanceDays(7);
    await use(ListingExpiryJob).run();
    expect((await row(listing)).status).toBe(ListingStatus.Expired);
    expect(await kinds()).toEqual(['listing_expiring', 'listing_expired']);
  });

  describe('revisions (PROP-014, PROP-015)', () => {
    let listing: string;

    beforeEach(async () => {
      listing = await readyListing(harness, world, moderator, 'owner');
      await publish(harness, world.owner, listing);
    });

    const revisions = async () =>
      (await use(ListListingRevisionsUseCase).execute(await world.owner.subject(), listing, {}))
        .items;

    it('keeps a small change public, with a revision of what was there before', async () => {
      await use(UpdateListingUseCase).execute(await world.owner.subject(), listing, {
        description: `${DESCRIPTION} Freshly painted.`,
        price: {
          amount: { amountMinor: 8_900_00, currency: asCurrencyCode('GHS') },
          basis: PriceBasis.PerMonth,
        },
      });
      expect((await row(listing)).status).toBe(ListingStatus.Published);
      expect(await revisions()).toEqual([
        expect.objectContaining({
          changed: ['description', 'price'],
          material: false,
          previous: {
            description: DESCRIPTION,
            price: {
              amount: { amountMinor: 8_500_00, currency: 'GHS' },
              basis: PriceBasis.PerMonth,
            },
          },
        }),
      ]);
    });

    it('takes a material price change back to review before it is public', async () => {
      const before = (await row(listing)).content_version;
      await use(UpdateListingUseCase).execute(await world.owner.subject(), listing, {
        price: {
          amount: { amountMinor: 10_200_00, currency: asCurrencyCode('GHS') },
          basis: PriceBasis.PerMonth,
        },
      });
      expect((await row(listing)).status).toBe(ListingStatus.InReview);
      expect(await revisions()).toEqual([
        expect.objectContaining({ changed: ['price'], material: true }),
      ]);
      const [pending] = await query<Array<{ status: string; content_version: number }>>(
        `SELECT status, content_version FROM listing_reviews WHERE listing_id = $1 ORDER BY requested_at DESC LIMIT 1`,
        [listing],
      );
      expect(pending).toEqual({ status: ListingReviewStatus.Pending, content_version: before + 1 });
    });

    it('returns every published listing on a property to review when its address changes', async () => {
      const mandated = await readyListing(harness, world, moderator, 'agency');
      await publish(harness, world.agent, mandated);
      await use(UpdatePropertyUseCase).execute(await world.owner.subject(), world.dwellingId, {
        address: {
          streetLine: '2 Ring Road East',
          locality: 'Osu',
          administrativeArea: 'Greater Accra',
          country: 'GH',
        },
      });
      for (const id of [listing, mandated]) {
        expect((await row(id)).status).toBe(ListingStatus.InReview);
      }
      expect(await revisions()).toEqual([
        expect.objectContaining({
          changed: ['address'],
          material: true,
          previous: expect.objectContaining({ houseNumber: '14', streetLine: 'Liberation Road' }),
        }),
      ]);
    });
  });

  it('is the only code that names the gate’s setting (INV-D5)', () => {
    const source = resolve(__dirname, '../../src');
    const naming = readdirSync(source, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
      .filter((file) => readFileSync(resolve(source, file), 'utf8').includes('pmtp.publish_gate'))
      .sort();
    expect(naming).toEqual([
      'infrastructure/database/migrations/1796290000000-Listings.ts',
      'modules/listings/application/publish-gate.ts',
    ]);
  });

  it('photos the gate relies on came through the quarantine', async () => {
    const listing = await readyListing(harness, world, moderator, 'owner');
    await approvedPhoto(harness, world.owner, listing);
    const media = await query<Array<{ status: string; scanned_at: Date | null }>>(
      `SELECT status, scanned_at FROM media_items WHERE listing_id = $1`,
      [listing],
    );
    expect(media.every((item) => item.status === 'approved' && item.scanned_at !== null)).toBe(
      true,
    );
  });
});
