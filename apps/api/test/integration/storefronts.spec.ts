import {
  AuditAction,
  AuthorityCondition,
  ErrorCode,
  OrganizationType,
  OwnerKind,
  PlatformRole,
  StorefrontAssetKind,
  StorefrontCondition,
  StorefrontReviewOutcome,
  StorefrontRevisionStatus,
} from '@officialjwise/property-booking-contracts';
import { EligibilityQueries } from '../../src/modules/mandates/application/authority.queries';
import {
  ReinstateOrganizationUseCase,
  SuspendOrganizationUseCase,
} from '../../src/modules/organizations/application/organizations/organization-status-changer';
import { presentPublicStorefront } from '../../src/modules/storefronts/api/presenters';
import { StorefrontVisibility } from '../../src/modules/storefronts/application/storefront-visibility';
import {
  AddStorefrontContentStandardUseCase,
  StorefrontContentStandards,
} from '../../src/modules/storefronts/application/content-standards';
import {
  GetPublicStorefrontUseCase,
  ListStorefrontListingsUseCase,
  ServePublicStorefrontAssetUseCase,
} from '../../src/modules/storefronts/application/public-storefront.use-cases';
import {
  DecideStorefrontRevisionUseCase,
  ListStorefrontReviewsUseCase,
  SubmitStorefrontRevisionUseCase,
} from '../../src/modules/storefronts/application/storefront-revisions.use-cases';
import {
  ChangeStorefrontSlugUseCase,
  CreateStorefrontUseCase,
  GetStorefrontUseCase,
} from '../../src/modules/storefronts/application/storefront.use-cases';
import { truncateAll } from '../database-harness';
import {
  catalogueWorld,
  moderatorOf,
  publish,
  readyListing,
  type CatalogueWorld,
} from '../support/catalogue-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { takenDownProfile } from '../support/moderation-flows';
import {
  addMember,
  createOrganization,
  person,
  staffPerson,
  type Person,
} from '../support/organization-flows';
import {
  STOREFRONT_CONTENT,
  liveStorefront,
  reviewedRevision,
  storefrontAsset,
} from '../support/storefront-flows';
import { verifyOrganization } from '../support/verification-flows';
import { signIn, subjectOf } from '../support/identity-flows';

const DAY_MS = 86_400_000;

/**
 * ADS-001 to ADS-006: an organization's public storefront, and what keeps it
 * honest. The storefront is public only while the publish gate's own
 * organization conditions hold, so most of this is about it disappearing.
 */
describe('storefronts (ADS-001 to ADS-006)', () => {
  let harness: ApplicationHarness;
  let world: CatalogueWorld;
  let moderator: Person;
  let support: Person;

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const publicPage = (slug: string) => use(GetPublicStorefrontUseCase).execute(slug);
  const isPublic = async (slug: string) => {
    try {
      await publicPage(slug);
      return true;
    } catch (error) {
      expect(error).toMatchObject({ code: ErrorCode.NOT_FOUND });
      return false;
    }
  };
  const unmetOf = async (who: Person, organizationId: string) =>
    (await use(GetStorefrontUseCase).execute(await who.subject(), organizationId)).standing.unmet;
  /** The conditions unmet now, read without a session, for a test that moves the clock past a token's life. */
  const unmetNow = async (organizationId: string) =>
    (
      await use(StorefrontVisibility).evaluate(
        harness.dataSource.manager,
        organizationId,
        harness.clock.now(),
      )
    ).unmet;
  /** A session started now, for a test that moved the clock past the first one. */
  const signedInAgain = async (who: Person) =>
    subjectOf(harness, (await signIn(harness, who.email)).accessToken);
  const legalCaseOf = async (organizationId: string) =>
    (
      await query<Array<{ id: string; valid_until: Date }>>(
        `SELECT id, valid_until FROM verification_cases
          WHERE subject_type = 'organization_legal' AND subject_id = $1 AND status = 'approved'`,
        [organizationId],
      )
    )[0]!;
  const slugRows = (organizationId: string) =>
    query<
      Array<{
        slug: string;
        claimed_at: Date;
        released_at: Date | null;
        reserved_until: Date | null;
      }>
    >(
      `SELECT slug, claimed_at, released_at, reserved_until FROM storefront_slugs
        WHERE organization_id = $1 ORDER BY claimed_at, id`,
      [organizationId],
    );

  beforeAll(async () => {
    harness = await bootApplication();
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    await truncateAll(harness.dataSource);
    harness.clock.set('2026-06-01T09:00:00.000Z');
    world = await catalogueWorld(harness);
    moderator = await moderatorOf(harness);
    support = await staffPerson(harness, 'support@platform.test', [PlatformRole.SupportAgent]);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await harness.close();
  });

  describe('the public page (ADS-001, ADS-002)', () => {
    it('is public only once a moderator approves its content, and shows only the approved content', async () => {
      await use(CreateStorefrontUseCase).execute(
        await world.agent.subject(),
        world.agency,
        'accra-homes',
      );
      expect(await isPublic('accra-homes')).toBe(false);
      expect(await unmetOf(world.agent, world.agency)).toEqual([
        StorefrontCondition.ContentApproved,
      ]);

      const first = await use(SubmitStorefrontRevisionUseCase).execute(
        await world.agent.subject(),
        world.agency,
        STOREFRONT_CONTENT,
      );
      expect(first.status).toBe(StorefrontRevisionStatus.Submitted);
      expect(await isPublic('accra-homes')).toBe(false);

      await use(DecideStorefrontRevisionUseCase).execute(await moderator.subject(), first.id, {
        outcome: StorefrontReviewOutcome.Approved,
        reason: 'Meets the content standard.',
      });
      const page = presentPublicStorefront(await publicPage('accra-homes'));
      expect(page).toMatchObject({
        slug: 'accra-homes',
        organization: { id: world.agency, displayName: 'Accra Homes', countryCode: 'GH' },
        tagline: STOREFRONT_CONTENT.tagline,
        about: STOREFRONT_CONTENT.about,
        accentColour: '#1f6feb',
        logoUrl: null,
        bannerUrl: null,
      });

      // A new revision waits, and the page keeps the approved one until it is decided.
      await use(SubmitStorefrontRevisionUseCase).execute(
        await world.agent.subject(),
        world.agency,
        { ...STOREFRONT_CONTENT, tagline: 'A newer tagline nobody has reviewed' },
      );
      expect((await publicPage('accra-homes')).content.tagline).toBe(STOREFRONT_CONTENT.tagline);
      // A rejected one never shows.
      const [pending] = (
        await use(ListStorefrontReviewsUseCase).execute(await moderator.subject(), {})
      ).items;
      await use(DecideStorefrontRevisionUseCase).execute(await moderator.subject(), pending!.id, {
        outcome: StorefrontReviewOutcome.Rejected,
        reason: 'Not what the organization does.',
      });
      expect((await publicPage('accra-homes')).content.tagline).toBe(STOREFRONT_CONTENT.tagline);
    });

    it('shows an allowlist and nothing else: no legal name, no ids of people or cases', async () => {
      await liveStorefront(harness, world.agent, moderator, world.agency, 'accra-homes');
      const page = presentPublicStorefront(await publicPage('accra-homes'));
      expect(Object.keys(page).sort()).toEqual(
        [
          'about',
          'accentColour',
          'bannerUrl',
          'licenceRequired',
          'licences',
          'logoUrl',
          'organization',
          'slug',
          'tagline',
          'trustSignals',
          'updatedAt',
        ].sort(),
      );
      expect(Object.keys(page.organization).sort()).toEqual(
        ['countryCode', 'displayName', 'id', 'type'].sort(),
      );
      const body = JSON.stringify(page);
      for (const secret of [
        'Limited',
        world.agent.userId,
        world.agent.email,
        world.licenceCaseId,
        world.agencyLegalCaseId,
        world.agentProfileId,
        moderator.userId,
      ]) {
        expect(body).not.toContain(secret);
      }
    });

    it('disappears the moment the organization is suspended, and returns on reinstatement (ADS-002)', async () => {
      await liveStorefront(harness, world.agent, moderator, world.agency, 'accra-homes');
      await use(SuspendOrganizationUseCase).execute(
        await support.subject(),
        world.agency,
        'Complaints under review.',
      );
      // Before any event is delivered or job run.
      expect(await isPublic('accra-homes')).toBe(false);
      await expect(
        use(ListStorefrontListingsUseCase).execute('accra-homes', {}),
      ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
      expect(await unmetOf(support, world.agency)).toContain(
        StorefrontCondition.OrganizationActive,
      );

      await use(ReinstateOrganizationUseCase).execute(
        await support.subject(),
        world.agency,
        'Complaints resolved.',
      );
      expect(await isPublic('accra-homes')).toBe(true);
    });

    it('disappears at the instant its legal verification lapses, with nothing run (ADS-002)', async () => {
      await liveStorefront(harness, world.owner, moderator, world.ownerOrganization, 'mensah');
      const { valid_until: validUntil } = await legalCaseOf(world.ownerOrganization);

      harness.clock.set(new Date(validUntil.getTime() - 1));
      expect(await isPublic('mensah')).toBe(true);
      harness.clock.set(validUntil);
      expect(await isPublic('mensah')).toBe(false);
      expect(await unmetNow(world.ownerOrganization)).toEqual([
        StorefrontCondition.OrganizationVerified,
      ]);
    });

    it('disappears on a direct write to the organization, with no use-case involved (ADS-002)', async () => {
      await liveStorefront(harness, world.agent, moderator, world.agency, 'accra-homes');
      await query(
        `UPDATE organizations SET status = 'suspended', suspended_at = now() WHERE id = $1`,
        [world.agency],
      );
      expect(await isPublic('accra-homes')).toBe(false);
      await query(`UPDATE organizations SET status = 'active', suspended_at = NULL WHERE id = $1`, [
        world.agency,
      ]);
      expect(await isPublic('accra-homes')).toBe(true);
    });

    it('disappears on a direct write ending the legal verification, with no use-case involved (ADS-002)', async () => {
      await liveStorefront(harness, world.owner, moderator, world.ownerOrganization, 'mensah');
      harness.clock.advanceMs(DAY_MS);
      const legal = await legalCaseOf(world.ownerOrganization);
      await query(`UPDATE verification_cases SET valid_until = $2 WHERE id = $1`, [
        legal.id,
        harness.clock.now(),
      ]);
      expect(await isPublic('mensah')).toBe(false);
    });

    it('reuses the publish gate’s organization conditions rather than a second set (ADS-002)', async () => {
      await liveStorefront(harness, world.owner, moderator, world.ownerOrganization, 'mensah');
      const listingId = await readyListing(harness, world, moderator, 'owner');
      const queries = use(EligibilityQueries);
      const original = queries.organizationConditions.bind(queries);
      const spy = vi
        .spyOn(queries, 'organizationConditions')
        .mockImplementation(async (manager, organizationId, at) => ({
          ...(await original(manager, organizationId, at)),
          unmet: [AuthorityCondition.OrganizationActive],
        }));

      // One answer, from one place, refuses both.
      expect(await isPublic('mensah')).toBe(false);
      await expect(publish(harness, world.owner, listingId)).rejects.toMatchObject({
        code: ErrorCode.PUBLISH_GATE_FAILED,
      });
      expect(spy.mock.calls.map(([, organizationId]) => organizationId)).toEqual(
        expect.arrayContaining([world.ownerOrganization]),
      );
      expect(spy.mock.calls.length).toBeGreaterThanOrEqual(2);

      spy.mockRestore();
      expect(await isPublic('mensah')).toBe(true);
      await publish(harness, world.owner, listingId);
    });

    it('lists only the organization’s public listings, and none once the storefront is gone', async () => {
      await liveStorefront(harness, world.owner, moderator, world.ownerOrganization, 'mensah');
      const listingId = await readyListing(harness, world, moderator, 'owner');
      expect((await use(ListStorefrontListingsUseCase).execute('mensah', {})).items).toEqual([]);
      await publish(harness, world.owner, listingId);
      // The agency's listing of the same dwelling is not the owner's.
      const agencyListing = await readyListing(harness, world, moderator, 'agency');
      await publish(harness, world.agent, agencyListing);

      const page = await use(ListStorefrontListingsUseCase).execute('mensah', {});
      expect(page.items.map((listing) => listing.id)).toEqual([listingId]);

      await query(
        `UPDATE organizations SET status = 'suspended', suspended_at = now() WHERE id = $1`,
        [world.ownerOrganization],
      );
      await expect(use(ListStorefrontListingsUseCase).execute('mensah', {})).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
    });

    it('is hidden with its organization’s profile when a moderator takes the profile down', async () => {
      await liveStorefront(harness, world.agent, moderator, world.agency, 'accra-homes');
      const reporter = await person(harness, 'reporter@example.test');
      await takenDownProfile(harness, reporter, moderator, world.agency);
      expect(await isPublic('accra-homes')).toBe(false);
      expect(await unmetOf(world.agent, world.agency)).toEqual([StorefrontCondition.NotTakenDown]);
    });
  });

  describe('licences (ADS-004)', () => {
    it('shows the licence where the market requires one, from phase 2’s licensing record', async () => {
      await liveStorefront(harness, world.agent, moderator, world.agency, 'accra-homes');
      const page = presentPublicStorefront(await publicPage('accra-homes'));
      expect(page.licenceRequired).toBe(true);
      expect(page.licences).toEqual([
        {
          number: 'REAC/B/2026/77',
          class: 'broker',
          issuingAuthority: 'Real Estate Agency Council',
          expiresOn: '2027-12-31',
        },
      ]);
      expect(page.trustSignals.map((signal) => signal.subjectType)).toEqual(['organization_legal']);
    });

    it('requires no licence of an owner', async () => {
      await liveStorefront(harness, world.owner, moderator, world.ownerOrganization, 'mensah');
      const page = presentPublicStorefront(await publicPage('mensah'));
      expect(page.licenceRequired).toBe(false);
      expect(page.licences).toEqual([]);
    });

    it('disappears when the only licence lapses, rather than showing an agency with none', async () => {
      await liveStorefront(harness, world.agent, moderator, world.agency, 'accra-homes');
      // The licence verification runs 200 days; the legal one 365.
      harness.clock.advanceMs(201 * DAY_MS);
      expect(await isPublic('accra-homes')).toBe(false);
      expect(await unmetNow(world.agency)).toEqual([StorefrontCondition.LicenceValid]);
    });
  });

  describe('slugs (ADS-005)', () => {
    it('refuses a slug another organization holds, and a reserved or endorsing one', async () => {
      await use(CreateStorefrontUseCase).execute(
        await world.agent.subject(),
        world.agency,
        'accra-homes',
      );
      await expect(
        use(CreateStorefrontUseCase).execute(
          await world.owner.subject(),
          world.ownerOrganization,
          'accra-homes',
        ),
      ).rejects.toMatchObject({ code: ErrorCode.STOREFRONT_SLUG_UNAVAILABLE });
      for (const slug of ['admin', 'verified-homes', 'Mensah', 'a', 'mensah--family']) {
        await expect(
          use(CreateStorefrontUseCase).execute(
            await world.owner.subject(),
            world.ownerOrganization,
            slug,
          ),
        ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
      }
      await expect(
        use(CreateStorefrontUseCase).execute(
          await world.agent.subject(),
          world.agency,
          'accra-homes-two',
        ),
      ).rejects.toMatchObject({ code: ErrorCode.CONFLICT });
    });

    it('releases the old slug on a change, and the old address shows nothing', async () => {
      await liveStorefront(harness, world.agent, moderator, world.agency, 'accra-homes');
      await use(ChangeStorefrontSlugUseCase).execute(
        await world.agent.subject(),
        world.agency,
        'accra-homes-ltd',
      );
      expect(await isPublic('accra-homes')).toBe(false);
      expect(await isPublic('accra-homes-ltd')).toBe(true);

      const [released, held] = await slugRows(world.agency);
      expect(released!.slug).toBe('accra-homes');
      expect(released!.released_at).not.toBeNull();
      // Dated by the database, 90 days on.
      expect(released!.reserved_until!.getTime() - released!.released_at!.getTime()).toBe(
        90 * DAY_MS,
      );
      expect(held).toMatchObject({ slug: 'accra-homes-ltd', released_at: null });
      const [audit] = await query<Array<{ metadata: unknown }>>(
        `SELECT metadata FROM audit_events WHERE action = $1`,
        [AuditAction.StorefrontSlugChanged],
      );
      expect(audit!.metadata).toEqual({ from: 'accra-homes', to: 'accra-homes-ltd' });
    });

    it('refuses a released slug to another organization inside the cooling-off period, through the use-case', async () => {
      await use(CreateStorefrontUseCase).execute(
        await world.agent.subject(),
        world.agency,
        'accra-homes',
      );
      await use(ChangeStorefrontSlugUseCase).execute(
        await world.agent.subject(),
        world.agency,
        'accra-homes-ltd',
      );
      await expect(
        use(CreateStorefrontUseCase).execute(
          await world.owner.subject(),
          world.ownerOrganization,
          'accra-homes',
        ),
      ).rejects.toMatchObject({ code: ErrorCode.STOREFRONT_SLUG_UNAVAILABLE });
      // The fixed clock is far from the database's: the window is the database's own.
      harness.clock.advanceMs(365 * DAY_MS);
      await expect(
        use(CreateStorefrontUseCase).execute(
          await signedInAgain(world.owner),
          world.ownerOrganization,
          'accra-homes',
        ),
      ).rejects.toMatchObject({ code: ErrorCode.STOREFRONT_SLUG_UNAVAILABLE });
    });

    it('lets the organization that released a slug take it back', async () => {
      await liveStorefront(harness, world.agent, moderator, world.agency, 'accra-homes');
      for (const slug of ['accra-homes-ltd', 'accra-homes']) {
        await use(ChangeStorefrontSlugUseCase).execute(
          await world.agent.subject(),
          world.agency,
          slug,
        );
      }
      expect(await isPublic('accra-homes')).toBe(true);
      expect((await slugRows(world.agency)).map((row) => row.slug)).toEqual([
        'accra-homes',
        'accra-homes-ltd',
        'accra-homes',
      ]);
    });

    it('refuses a released slug inside the window in the database, whatever the caller (ADS-005)', async () => {
      await use(CreateStorefrontUseCase).execute(
        await world.agent.subject(),
        world.agency,
        'accra-homes',
      );
      await use(ChangeStorefrontSlugUseCase).execute(
        await world.agent.subject(),
        world.agency,
        'accra-homes-ltd',
      );
      await use(CreateStorefrontUseCase).execute(
        await world.owner.subject(),
        world.ownerOrganization,
        'mensah',
      );
      // The owner gives up its own slug, so only the cooling-off stands in the way.
      await query(
        `UPDATE storefront_slugs SET released_by = $2 WHERE organization_id = $1 AND released_at IS NULL`,
        [world.ownerOrganization, world.owner.userId],
      );
      const claim = (claimedAt?: string) =>
        query(
          `INSERT INTO storefront_slugs (id, slug, organization_id, claimed_by${claimedAt ? ', claimed_at' : ''})
           VALUES (gen_random_uuid(), 'accra-homes', $1, $2${claimedAt ? ', $3' : ''})`,
          claimedAt
            ? [world.ownerOrganization, world.owner.userId, claimedAt]
            : [world.ownerOrganization, world.owner.userId],
        );
      await expect(claim()).rejects.toMatchObject({
        driverError: { code: '23P01', constraint: 'storefront_slugs_cooling_off' },
      });
      // A backdated claim is dated by the database all the same.
      await expect(claim('2020-01-01T00:00:00Z')).rejects.toMatchObject({
        driverError: { code: '23P01', constraint: 'storefront_slugs_cooling_off' },
      });
      // A claim cannot be born released, to slip under the window.
      await expect(
        query(
          `INSERT INTO storefront_slugs (id, slug, organization_id, claimed_by, released_by, released_at, reserved_until)
           VALUES (gen_random_uuid(), 'accra-homes', $1, $2, $2, now(), now())`,
          [world.ownerOrganization, world.owner.userId],
        ),
      ).rejects.toMatchObject({
        driverError: { constraint: 'storefront_slugs_claimed_unreleased' },
      });
      // The window cannot be shortened, the release undone, or the row removed.
      for (const sql of [
        `UPDATE storefront_slugs SET reserved_until = now() WHERE slug = 'accra-homes'`,
        `UPDATE storefront_slugs SET released_at = NULL, released_by = NULL, reserved_until = NULL WHERE slug = 'accra-homes'`,
        `UPDATE storefront_slugs SET slug = 'somewhere-else' WHERE slug = 'accra-homes'`,
      ]) {
        await expect(query(sql)).rejects.toMatchObject({
          driverError: { constraint: 'storefront_slugs_release_only' },
        });
      }
      await expect(
        query(`DELETE FROM storefront_slugs WHERE slug = 'accra-homes'`),
      ).rejects.toThrow(/append-only/);
      // A held slug cannot be released without saying who released it.
      await expect(
        query(`UPDATE storefront_slugs SET released_at = now() WHERE slug = 'accra-homes-ltd'`),
      ).rejects.toMatchObject({ driverError: { constraint: 'storefront_slugs_release_only' } });
    });

    it('lets another organization take a slug once its window has passed, and not a day before', async () => {
      await use(CreateStorefrontUseCase).execute(
        await world.agent.subject(),
        world.agency,
        'accra-homes',
      );
      await use(CreateStorefrontUseCase).execute(
        await world.owner.subject(),
        world.ownerOrganization,
        'mensah',
      );
      // History the guard would never let anyone write: two slugs the agency
      // released 91 and 89 days ago. The guard is off for the write alone.
      await harness.dataSource.transaction(async (manager) => {
        await manager.query(`ALTER TABLE storefront_slugs DISABLE TRIGGER storefront_slugs_guard`);
        for (const [slug, daysAgo] of [
          ['old-accra-homes', 91],
          ['recent-accra-homes', 89],
        ] as const) {
          await manager.query(
            `INSERT INTO storefront_slugs
               (id, slug, organization_id, claimed_by, claimed_at, released_by, released_at, reserved_until)
             VALUES (gen_random_uuid(), $1, $2, $3, now() - interval '400 days', $3,
                     now() - make_interval(days => $4::int),
                     now() - make_interval(days => $4::int) + pmtp_storefront_slug_cooling_off())`,
            [slug, world.agency, world.agent.userId, daysAgo],
          );
        }
        await manager.query(`ALTER TABLE storefront_slugs ENABLE TRIGGER storefront_slugs_guard`);
      });

      await expect(
        use(ChangeStorefrontSlugUseCase).execute(
          await world.owner.subject(),
          world.ownerOrganization,
          'recent-accra-homes',
        ),
      ).rejects.toMatchObject({ code: ErrorCode.STOREFRONT_SLUG_UNAVAILABLE });
      await use(ChangeStorefrontSlugUseCase).execute(
        await world.owner.subject(),
        world.ownerOrganization,
        'old-accra-homes',
      );
      expect((await slugRows(world.ownerOrganization)).at(-1)).toMatchObject({
        slug: 'old-accra-homes',
        released_at: null,
      });
    });
  });

  describe('branding and moderation (ADS-003)', () => {
    it('serves only an approved revision’s images, stripped of their metadata', async () => {
      await use(CreateStorefrontUseCase).execute(
        await world.agent.subject(),
        world.agency,
        'accra-homes',
      );
      const logo = await storefrontAsset(harness, world.agent, world.agency);
      const banner = await storefrontAsset(
        harness,
        world.agent,
        world.agency,
        StorefrontAssetKind.Banner,
      );
      await reviewedRevision(harness, world.agent, moderator, world.agency, {
        logoAssetId: logo,
      });
      const served = await use(ServePublicStorefrontAssetUseCase).execute('accra-homes', logo);
      const bytes = served.content.toString('latin1');
      expect(bytes).not.toContain('GPSLatitude');
      expect(bytes).not.toContain('Oxford Street');
      expect(presentPublicStorefront(await publicPage('accra-homes')).logoUrl).toBe(
        `/storefronts/accra-homes/assets/${logo}`,
      );
      // Uploaded, even submitted, but not approved: not public.
      await use(SubmitStorefrontRevisionUseCase).execute(
        await world.agent.subject(),
        world.agency,
        { ...STOREFRONT_CONTENT, logoAssetId: logo, bannerAssetId: banner },
      );
      await expect(
        use(ServePublicStorefrontAssetUseCase).execute('accra-homes', banner),
      ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    });

    it('refuses an asset of the wrong kind, of another organization, or not yet scanned', async () => {
      await use(CreateStorefrontUseCase).execute(
        await world.agent.subject(),
        world.agency,
        'accra-homes',
      );
      await use(CreateStorefrontUseCase).execute(
        await world.owner.subject(),
        world.ownerOrganization,
        'mensah',
      );
      const banner = await storefrontAsset(
        harness,
        world.agent,
        world.agency,
        StorefrontAssetKind.Banner,
      );
      const ownersLogo = await storefrontAsset(harness, world.owner, world.ownerOrganization);
      const [quarantinedRow] = await query<Array<{ id: string }>>(
        `INSERT INTO storefront_assets
           (id, organization_id, kind, status, content_type, byte_size, storage_key, uploaded_by, uploaded_at)
         VALUES (gen_random_uuid(), $1, 'logo', 'quarantined', 'image/jpeg', 10, 'storefront-assets/q', $2, now())
         RETURNING id`,
        [world.agency, world.agent.userId],
      );
      const quarantined = quarantinedRow!.id;
      for (const logoAssetId of [banner, ownersLogo, quarantined]) {
        await expect(
          use(SubmitStorefrontRevisionUseCase).execute(await world.agent.subject(), world.agency, {
            ...STOREFRONT_CONTENT,
            logoAssetId,
          }),
        ).rejects.toMatchObject({ code: ErrorCode.STOREFRONT_ASSET_INVALID });
      }

      // And in the database, whatever the caller.
      const insertRevision = (status: string, logoAssetId: string | null) =>
        query(
          `INSERT INTO storefront_revisions
             (id, organization_id, version, status, tagline, logo_asset_id, content_standard_version,
              submitted_by, submitted_at)
           VALUES (gen_random_uuid(), $1, 50, $2, 'A tagline', $3, 'placeholder-2026-12', $4, now())`,
          [world.agency, status, logoAssetId, world.agent.userId],
        );
      for (const logoAssetId of [banner, ownersLogo, quarantined]) {
        await expect(insertRevision('submitted', logoAssetId)).rejects.toMatchObject({
          driverError: { constraint: 'storefront_revisions_assets_approved' },
        });
      }
      await expect(insertRevision('approved', null)).rejects.toMatchObject({
        driverError: { constraint: 'storefront_revisions_born_submitted' },
      });
      // An asset never changes, so what was approved is what is shown.
      await expect(
        query(
          `UPDATE storefront_assets SET status = 'approved', scanned_at = now() WHERE id = $1`,
          [quarantined],
        ),
      ).rejects.toThrow(/append-only/);
    });

    it('decides a revision once, never by its author, and never edits what was decided', async () => {
      await use(CreateStorefrontUseCase).execute(
        await world.agent.subject(),
        world.agency,
        'accra-homes',
      );
      const approved = await reviewedRevision(harness, world.agent, moderator, world.agency);
      await expect(
        use(DecideStorefrontRevisionUseCase).execute(await moderator.subject(), approved, {
          outcome: StorefrontReviewOutcome.Rejected,
          reason: 'Changed my mind.',
        }),
      ).rejects.toMatchObject({ code: ErrorCode.STOREFRONT_REVISION_STATE_INVALID });

      for (const sql of [
        `UPDATE storefront_revisions SET tagline = 'Edited after approval' WHERE id = $1`,
        `UPDATE storefront_revisions SET status = 'rejected' WHERE id = $1`,
        `UPDATE storefront_revisions SET status = 'submitted', decided_by = NULL, decided_at = NULL, decision_reason = NULL WHERE id = $1`,
      ]) {
        await expect(query(sql, [approved])).rejects.toMatchObject({
          driverError: { constraint: 'storefront_revisions_decided_once' },
        });
      }
      await expect(
        query(`DELETE FROM storefront_revisions WHERE id = $1`, [approved]),
      ).rejects.toThrow(/append-only/);

      // Whoever submitted may never decide, whatever the caller.
      const pending = await use(SubmitStorefrontRevisionUseCase).execute(
        await world.agent.subject(),
        world.agency,
        STOREFRONT_CONTENT,
      );
      await expect(
        query(
          `UPDATE storefront_revisions SET status = 'approved', decided_by = submitted_by,
             decided_at = now(), decision_reason = 'Self-approved' WHERE id = $1`,
          [pending.id],
        ),
      ).rejects.toMatchObject({
        driverError: { constraint: 'storefront_revisions_decided_by_another' },
      });
    });

    it('refuses an endorsement or an unsubstantiated claim, names every finding, and records the refusal (ADS-003, ADS-006)', async () => {
      await use(CreateStorefrontUseCase).execute(
        await world.agent.subject(),
        world.agency,
        'accra-homes',
      );
      const error = await use(SubmitStorefrontRevisionUseCase)
        .execute(await world.agent.subject(), world.agency, {
          ...STOREFRONT_CONTENT,
          tagline: 'Verified by the platform',
          about: 'Guaranteed returns on every home, with a clean title.',
        })
        .catch((caught: unknown) => caught);
      expect(error).toMatchObject({
        code: ErrorCode.STOREFRONT_CLAIM_REFUSED,
        details: expect.arrayContaining([
          { field: 'tagline', rule: 'endorsement', message: 'contains "verified by"' },
          {
            field: 'about',
            rule: 'unsubstantiated_claim',
            message: 'contains "guaranteed returns"',
          },
          { field: 'about', rule: 'unsubstantiated_claim', message: 'contains "clean title"' },
        ]),
      });
      expect(await query(`SELECT count(*)::int AS count FROM storefront_revisions`)).toEqual([
        { count: 0 },
      ]);
      const [audit] = await query<Array<{ organization_id: string; metadata: unknown }>>(
        `SELECT organization_id, metadata FROM audit_events WHERE action = $1`,
        [AuditAction.StorefrontRevisionRefused],
      );
      expect(audit).toMatchObject({
        organization_id: world.agency,
        metadata: { contentStandard: 'placeholder-2026-12' },
      });
    });

    it('lets only a moderator see the queue and decide, and only an administrator submit', async () => {
      const member = await person(harness, 'member@agency.test');
      await addMember(harness, world.agent, world.agency, member);
      await use(CreateStorefrontUseCase).execute(
        await world.agent.subject(),
        world.agency,
        'accra-homes',
      );
      await expect(
        use(SubmitStorefrontRevisionUseCase).execute(
          await member.subject(),
          world.agency,
          STOREFRONT_CONTENT,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      await expect(
        use(SubmitStorefrontRevisionUseCase).execute(
          await world.owner.subject(),
          world.agency,
          STOREFRONT_CONTENT,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
      const revision = await use(SubmitStorefrontRevisionUseCase).execute(
        await world.agent.subject(),
        world.agency,
        STOREFRONT_CONTENT,
      );
      await expect(
        use(ListStorefrontReviewsUseCase).execute(await support.subject(), {}),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      for (const who of [support, world.agent]) {
        await expect(
          use(DecideStorefrontRevisionUseCase).execute(await who.subject(), revision.id, {
            outcome: StorefrontReviewOutcome.Approved,
            reason: 'Looks fine to me.',
          }),
        ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      }
    });
  });

  describe('the content standard (ADS-006, [GATE-LEGAL])', () => {
    it('ships a marked placeholder, records it on every revision, and refuses it in production', async () => {
      const [placeholder] = await query<Array<{ is_placeholder: boolean; text: string }>>(
        `SELECT is_placeholder, text FROM storefront_content_standards WHERE version = 'placeholder-2026-12'`,
      );
      expect(placeholder!.is_placeholder).toBe(true);
      expect(placeholder!.text).toMatch(/^\[PLACEHOLDER WORDING: NOT REVIEWED BY COUNSEL/);

      await use(CreateStorefrontUseCase).execute(
        await world.agent.subject(),
        world.agency,
        'accra-homes',
      );
      const revision = await use(SubmitStorefrontRevisionUseCase).execute(
        await world.agent.subject(),
        world.agency,
        STOREFRONT_CONTENT,
      );
      expect(revision.contentStandardVersion).toBe('placeholder-2026-12');

      const production = new StorefrontContentStandards({ ...harness.config, env: 'production' });
      await expect(production.current(harness.dataSource.manager)).rejects.toMatchObject({
        code: ErrorCode.SERVICE_UNAVAILABLE,
      });
      const missing = new StorefrontContentStandards({
        ...harness.config,
        storefronts: { contentStandardVersion: 'counsel-2099-01' },
      });
      await expect(missing.current(harness.dataSource.manager)).rejects.toMatchObject({
        code: ErrorCode.SERVICE_UNAVAILABLE,
      });
    });

    it('takes counsel’s wording as a new version, with no code change', async () => {
      const administrator = await staffPerson(harness, 'admin@platform.test', [
        PlatformRole.Administrator,
      ]);
      const wording = {
        version: 'counsel-2027-01',
        text: 'Counsel’s reviewed standard for storefront claims, synthetic for the test.',
        screenedPhrases: ['sea view guaranteed', 'sea view guaranteed'],
      };
      for (const who of [moderator, world.agent]) {
        await expect(
          use(AddStorefrontContentStandardUseCase).execute(await who.subject(), wording),
        ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      }
      const added = await use(AddStorefrontContentStandardUseCase).execute(
        await administrator.subject(),
        wording,
      );
      expect(added).toMatchObject({
        isPlaceholder: false,
        screenedPhrases: ['sea view guaranteed'],
      });
      await expect(
        use(AddStorefrontContentStandardUseCase).execute(await administrator.subject(), wording),
      ).rejects.toMatchObject({ code: ErrorCode.CONFLICT });

      // The deployment names the new version; production accepts it.
      const counsel = new StorefrontContentStandards({
        ...harness.config,
        env: 'production',
        storefronts: { contentStandardVersion: 'counsel-2027-01' },
      });
      vi.spyOn(use(StorefrontContentStandards), 'current').mockImplementation((manager) =>
        counsel.current(manager),
      );
      await use(CreateStorefrontUseCase).execute(
        await world.agent.subject(),
        world.agency,
        'accra-homes',
      );
      await expect(
        use(SubmitStorefrontRevisionUseCase).execute(await world.agent.subject(), world.agency, {
          ...STOREFRONT_CONTENT,
          about: 'Every flat has a sea view guaranteed.',
        }),
      ).rejects.toMatchObject({ code: ErrorCode.STOREFRONT_CLAIM_REFUSED });
      const revision = await use(SubmitStorefrontRevisionUseCase).execute(
        await world.agent.subject(),
        world.agency,
        STOREFRONT_CONTENT,
      );
      expect(revision.contentStandardVersion).toBe('counsel-2027-01');
    });

    it('never changes a version, and refuses a version named a placeholder that is not marked one', async () => {
      await expect(
        query(`UPDATE storefront_content_standards SET text = text || ' edited'`),
      ).rejects.toThrow(/append-only/);
      await expect(
        query(`DELETE FROM storefront_content_standards WHERE version = 'placeholder-2026-12'`),
      ).rejects.toThrow(/append-only/);
      await expect(
        query(
          `INSERT INTO storefront_content_standards (version, text, screened_phrases, is_placeholder, created_at)
           VALUES ('placeholder-2027-01', 'Twenty characters or more of text.', ARRAY['x y'], false, now())`,
        ),
      ).rejects.toMatchObject({
        driverError: { constraint: 'storefront_content_standards_placeholder_named' },
      });
    });
  });

  it('keeps one storefront per organization, of any type that can hold a profile', async () => {
    const founder = await person(harness, 'founder@estate.test');
    const officer = world.officer;
    const company = await createOrganization(harness, founder, {
      type: OrganizationType.Owner,
      ownerKind: OwnerKind.Company,
      legalName: 'Osu Estates Limited',
      displayName: 'Osu Estates',
    });
    await verifyOrganization(harness, founder, officer, company);
    await liveStorefront(harness, founder, moderator, company, 'osu-estates');
    expect(await isPublic('osu-estates')).toBe(true);
    await expect(
      query(
        `INSERT INTO storefronts (organization_id, created_by, created_at) VALUES ($1, $2, now())`,
        [company, founder.userId],
      ),
    ).rejects.toMatchObject({ driverError: { code: '23505' } });
    await expect(
      query(`DELETE FROM storefronts WHERE organization_id = $1`, [company]),
    ).rejects.toThrow(/append-only/);
  });
});
