import {
  ErrorCode,
  OrganizationRole,
  OrganizationType,
  OwnerKind,
  PlatformRole,
  StorefrontCondition,
  StorefrontReviewOutcome,
  VerificationSubjectType,
  type CursorPage,
  type OrganizationView,
  type PublicStorefront,
  type StorefrontAssetView,
  type StorefrontContentStandardView,
  type StorefrontRevisionView,
  type StorefrontView,
} from '@officialjwise/property-booking-contracts';
import { buildOpenApiDocument } from '../../src/bootstrap/swagger';
import { getTestDataSource } from '../database-harness';
import { jpegWithLocation, pdf } from '../support/evidence-files';
import { api, bootHttp, type HttpHarness } from '../support/http-harness';
import {
  approveOverHttp,
  signedUpOverHttp,
  staffOverHttp,
  submittedCaseOverHttp,
} from '../support/http-trust-flows';

const CONTENT = {
  tagline: 'Family homes to rent in Accra',
  about:
    'We let the homes our family owns, on long-term leases, and answer every enquiry ourselves.',
  accentColour: '#0A7B83',
};

/**
 * ADS-001 to ADS-006 over HTTP: the storefront journey, who may do what, and
 * what the edge refuses. An owner organization, so no licence is involved;
 * the licence rules are proven in the integration suite.
 */
describe('storefronts over HTTP (ADS-001 to ADS-006)', () => {
  let harness: HttpHarness;
  let administrator: string;
  let member: string;
  let outsider: string;
  let moderator: string;
  let support: string;
  let platformAdministrator: string;
  let organization: OrganizationView;

  const http = () => harness.http();
  const storefrontPath = (suffix = '') =>
    api(`/organizations/${organization.id}/storefront${suffix}`);

  beforeAll(async () => {
    harness = await bootHttp();
    await harness.reset();
    administrator = await signedUpOverHttp(harness, 'admin@mensah.test');
    member = await signedUpOverHttp(harness, 'member@mensah.test');
    outsider = await signedUpOverHttp(harness, 'outsider@elsewhere.test');
    const officer = await staffOverHttp(
      harness,
      'officer@platform.test',
      PlatformRole.VerificationOfficer,
    );
    moderator = await staffOverHttp(harness, 'moderator@platform.test', PlatformRole.Moderator);
    support = await staffOverHttp(harness, 'support@platform.test', PlatformRole.SupportAgent);
    platformAdministrator = await staffOverHttp(
      harness,
      'administrator@platform.test',
      PlatformRole.Administrator,
    );

    organization = (
      await http()
        .post(api('/organizations'))
        .set('Authorization', administrator)
        .send({
          type: OrganizationType.Owner,
          ownerKind: OwnerKind.Individual,
          legalName: 'Mensah Family',
          displayName: 'Mensah Family',
          countryCode: 'GH',
        })
        .expect(201)
    ).body as OrganizationView;
    const legal = await submittedCaseOverHttp(
      harness,
      administrator,
      organization.id,
      VerificationSubjectType.OrganizationLegal,
      organization.id,
      { kind: 'registration_certificate', file: pdf(), contentType: 'application/pdf' },
    );
    await approveOverHttp(harness, officer, legal.caseId);

    const invitation = (
      await http()
        .post(api(`/organizations/${organization.id}/invitations`))
        .set('Authorization', administrator)
        .send({ email: 'member@mensah.test', role: OrganizationRole.ReadOnly })
        .expect(201)
    ).body as { id: string };
    await http()
      .post(api(`/organization-invitations/${invitation.id}/acceptances`))
      .set('Authorization', member)
      .expect(201);
  });

  afterAll(async () => {
    await harness.close();
  });

  it('goes from created to public only through a moderator, and moves with its slug', async () => {
    const created = await http()
      .post(storefrontPath())
      .set('Authorization', administrator)
      .send({ slug: 'mensah-family' })
      .expect(201);
    expect(created.body as StorefrontView).toMatchObject({
      organizationId: organization.id,
      slug: 'mensah-family',
      live: false,
      unmetConditions: [StorefrontCondition.ContentApproved],
      approvedRevision: null,
      pendingRevision: null,
    });

    const hidden = await http().get(api('/storefronts/mensah-family')).expect(404);
    expect(hidden.body).toMatchObject({ error: { code: ErrorCode.NOT_FOUND } });
    expect(hidden.headers['x-correlation-id']).toBeDefined();

    const logo = (
      await http()
        .post(storefrontPath('/logos'))
        .set('Authorization', administrator)
        .attach('file', jpegWithLocation(), { filename: 'logo.jpg', contentType: 'image/jpeg' })
        .expect(201)
    ).body as StorefrontAssetView;
    expect(logo).toMatchObject({ kind: 'logo', status: 'approved', contentType: 'image/jpeg' });
    // A moderator sees the image before the public may.
    await http()
      .get(storefrontPath(`/assets/${logo.id}`))
      .set('Authorization', moderator)
      .expect(200);
    await http()
      .get(storefrontPath(`/assets/${logo.id}`))
      .set('Authorization', outsider)
      .expect(404);

    const revision = (
      await http()
        .post(storefrontPath('/revisions'))
        .set('Authorization', administrator)
        .send({ ...CONTENT, logoAssetId: logo.id })
        .expect(201)
    ).body as StorefrontRevisionView;
    expect(revision).toMatchObject({
      version: 1,
      status: 'submitted',
      accentColour: '#0a7b83',
      contentStandardVersion: 'placeholder-2026-12',
    });
    await http()
      .get(api(`/storefronts/mensah-family/assets/${logo.id}`))
      .expect(404);

    const queue = (
      await http().get(api('/storefront-reviews')).set('Authorization', moderator).expect(200)
    ).body as CursorPage<StorefrontRevisionView>;
    expect(queue.items.map((item) => item.id)).toEqual([revision.id]);
    await http()
      .post(api(`/storefront-revisions/${revision.id}/decisions`))
      .set('Authorization', moderator)
      .send({ outcome: StorefrontReviewOutcome.Approved, reason: 'Meets the content standard.' })
      .expect(201);

    const page = (await http().get(api('/storefronts/mensah-family')).expect(200))
      .body as PublicStorefront;
    expect(page).toMatchObject({
      slug: 'mensah-family',
      organization: { id: organization.id, displayName: 'Mensah Family', type: 'owner' },
      tagline: CONTENT.tagline,
      logoUrl: `/storefronts/mensah-family/assets/${logo.id}`,
      licenceRequired: false,
      licences: [],
    });
    const image = await http()
      .get(api(`/storefronts/mensah-family/assets/${logo.id}`))
      .expect(200);
    expect(image.headers['content-type']).toMatch(/^image\/jpeg/);
    expect(
      (await http().get(api('/storefronts/mensah-family/listings')).expect(200)).body,
    ).toMatchObject({
      items: [],
      pageInfo: { hasNextPage: false, nextCursor: null },
    });

    const moved = await http()
      .patch(storefrontPath())
      .set('Authorization', administrator)
      .send({ slug: 'mensah-homes' })
      .expect(200);
    expect((moved.body as StorefrontView).live).toBe(true);
    await http().get(api('/storefronts/mensah-family')).expect(404);
    await http().get(api('/storefronts/mensah-homes')).expect(200);
  });

  it('refuses another organization’s administrator on every storefront route, by prefix, and changes nothing (NFR-026)', async () => {
    // Every operation under the prefix, from the generated document, so a
    // route added later is covered without anyone remembering to add it.
    const document = buildOpenApiDocument(harness.app);
    const operations = Object.entries(document.paths).flatMap(([path, item]) =>
      path.startsWith(api('/organizations/{organizationId}/storefront'))
        ? (['get', 'post', 'put', 'patch', 'delete'] as const)
            .filter((method) => item[method])
            .map((method) => ({ method, path }))
        : [],
    );
    expect(operations.map(({ method, path }) => `${method.toUpperCase()} ${path}`).sort()).toEqual([
      'GET /api/v1/organizations/{organizationId}/storefront',
      'GET /api/v1/organizations/{organizationId}/storefront/assets/{assetId}',
      'PATCH /api/v1/organizations/{organizationId}/storefront',
      'POST /api/v1/organizations/{organizationId}/storefront',
      'POST /api/v1/organizations/{organizationId}/storefront/banners',
      'POST /api/v1/organizations/{organizationId}/storefront/logos',
      'POST /api/v1/organizations/{organizationId}/storefront/revisions',
    ]);

    const rival = await signedUpOverHttp(harness, 'rival.admin@elsewhere.test');
    await http()
      .post(api('/organizations'))
      .set('Authorization', rival)
      .send({
        type: OrganizationType.Owner,
        ownerKind: OwnerKind.Individual,
        legalName: 'Elsewhere Family',
        displayName: 'Elsewhere Family',
        countryCode: 'GH',
      })
      .expect(201);
    const asset = (
      await http()
        .post(storefrontPath('/logos'))
        .set('Authorization', administrator)
        .attach('file', jpegWithLocation(), { filename: 'logo.jpg', contentType: 'image/jpeg' })
        .expect(201)
    ).body as StorefrontAssetView;
    const database = await getTestDataSource();
    const snapshot = () =>
      database.query(
        `SELECT (SELECT count(*) FROM storefront_slugs WHERE organization_id = $1)::int AS slugs,
                (SELECT count(*) FROM storefront_revisions WHERE organization_id = $1)::int AS revisions,
                (SELECT count(*) FROM storefront_assets WHERE organization_id = $1)::int AS assets`,
        [organization.id],
      );
    const before = await snapshot();

    for (const { method, path } of operations) {
      const url = path.replace('{organizationId}', organization.id).replace('{assetId}', asset.id);
      let request = http()[method](url).set('Authorization', rival);
      if (path.endsWith('/logos') || path.endsWith('/banners')) {
        request = request.attach('file', jpegWithLocation(), {
          filename: 'rival.jpg',
          contentType: 'image/jpeg',
        });
      } else if (path.endsWith('/revisions')) {
        request = request.send(CONTENT);
      } else if (method === 'post' || method === 'patch') {
        request = request.send({ slug: 'rival-takeover' });
      }
      const response = await request;
      expect({ route: `${method.toUpperCase()} ${path}`, status: response.status }).toEqual({
        route: `${method.toUpperCase()} ${path}`,
        status: 404,
      });
    }
    expect(await snapshot()).toEqual(before);
  });

  it('lets administrators edit, members and staff read, and conceals the storefront from everyone else', async () => {
    await http()
      .post(storefrontPath('/revisions'))
      .set('Authorization', member)
      .send(CONTENT)
      .expect(403);
    await http()
      .patch(storefrontPath())
      .set('Authorization', member)
      .send({ slug: 'taken-over' })
      .expect(403);
    await http().get(storefrontPath()).set('Authorization', member).expect(200);
    await http().get(storefrontPath()).set('Authorization', support).expect(200);
    for (const caller of [outsider]) {
      await http().get(storefrontPath()).set('Authorization', caller).expect(404);
      await http()
        .post(storefrontPath('/revisions'))
        .set('Authorization', caller)
        .send(CONTENT)
        .expect(404);
    }
    await http().get(storefrontPath()).expect(401);
    await http().post(storefrontPath('/revisions')).send(CONTENT).expect(401);

    const pending = (
      await http()
        .post(storefrontPath('/revisions'))
        .set('Authorization', administrator)
        .send(CONTENT)
        .expect(201)
    ).body as StorefrontRevisionView;
    await http().get(api('/storefront-reviews')).set('Authorization', support).expect(403);
    for (const caller of [support, administrator]) {
      await http()
        .post(api(`/storefront-revisions/${pending.id}/decisions`))
        .set('Authorization', caller)
        .send({ outcome: StorefrontReviewOutcome.Approved, reason: 'Looks fine to me.' })
        .expect(403);
    }
    await http()
      .post(api(`/storefront-revisions/${pending.id}/decisions`))
      .set('Authorization', moderator)
      .send({ outcome: StorefrontReviewOutcome.Rejected, reason: 'Repeats the approved text.' })
      .expect(201);
    await http()
      .post(api(`/storefront-revisions/${pending.id}/decisions`))
      .set('Authorization', moderator)
      .send({ outcome: StorefrontReviewOutcome.Approved, reason: 'Second thoughts.' })
      .expect(409)
      .expect((response) =>
        expect(response.body).toMatchObject({
          error: { code: ErrorCode.STOREFRONT_REVISION_STATE_INVALID },
        }),
      );
  });

  it('refuses what the edge and the content standard refuse, with stable codes', async () => {
    for (const slug of ['Mensah', 'ab', 'mensah_family', 'admin', 'official-mensah']) {
      const refused = await http()
        .patch(storefrontPath())
        .set('Authorization', administrator)
        .send({ slug })
        .expect(422);
      expect(refused.body).toMatchObject({ error: { code: ErrorCode.VALIDATION_FAILED } });
    }
    await http()
      .patch(storefrontPath())
      .set('Authorization', administrator)
      .send({ slug: 'mensah-two', live: true })
      .expect(422);
    await http()
      .post(storefrontPath('/revisions'))
      .set('Authorization', administrator)
      .send({ ...CONTENT, status: 'approved' })
      .expect(422);
    await http()
      .post(storefrontPath('/revisions'))
      .set('Authorization', administrator)
      .send({ ...CONTENT, accentColour: 'teal' })
      .expect(422);
    await http().get(api('/storefronts/NOT%20A%20SLUG')).expect(422);

    const claim = await http()
      .post(storefrontPath('/revisions'))
      .set('Authorization', administrator)
      .send({ ...CONTENT, about: 'Risk-free investments, endorsed by the platform.' })
      .expect(422);
    expect(claim.body).toMatchObject({
      error: {
        code: ErrorCode.STOREFRONT_CLAIM_REFUSED,
        details: expect.arrayContaining([
          { field: 'about', rule: 'unsubstantiated_claim', message: 'contains "risk-free"' },
          { field: 'about', rule: 'endorsement', message: 'contains "endorsed by"' },
        ]),
      },
    });

    // Another organization cannot take a slug this one released.
    const rival = await signedUpOverHttp(harness, 'rival@agency.test');
    const rivalOrganization = (
      await http()
        .post(api('/organizations'))
        .set('Authorization', rival)
        .send({
          type: OrganizationType.Owner,
          ownerKind: OwnerKind.Individual,
          legalName: 'Rival Family',
          displayName: 'Rival Family',
          countryCode: 'GH',
        })
        .expect(201)
    ).body as OrganizationView;
    for (const slug of ['mensah-family', 'mensah-homes']) {
      const refused = await http()
        .post(api(`/organizations/${rivalOrganization.id}/storefront`))
        .set('Authorization', rival)
        .send({ slug })
        .expect(409);
      expect(refused.body).toMatchObject({
        error: { code: ErrorCode.STOREFRONT_SLUG_UNAVAILABLE },
      });
    }
  });

  it('publishes the content standard, and lets only a platform administrator add a version', async () => {
    const current = (await http().get(api('/storefront-content-standard')).expect(200))
      .body as StorefrontContentStandardView;
    expect(current).toMatchObject({ version: 'placeholder-2026-12', isPlaceholder: true });
    expect(current.screenedPhrases).toContain('guaranteed return');

    const wording = {
      version: 'counsel-2027-01',
      text: 'Counsel’s reviewed standard for storefront claims, synthetic for the test.',
      screenedPhrases: ['guaranteed return'],
    };
    await http()
      .post(api('/admin/storefront-content-standards'))
      .set('Authorization', moderator)
      .send(wording)
      .expect(403);
    await http()
      .post(api('/admin/storefront-content-standards'))
      .set('Authorization', platformAdministrator)
      .send({ ...wording, version: 'placeholder-2027-01' })
      .expect(422);
    const added = await http()
      .post(api('/admin/storefront-content-standards'))
      .set('Authorization', platformAdministrator)
      .send(wording)
      .expect(201);
    expect(added.body).toMatchObject({ version: 'counsel-2027-01', isPlaceholder: false });
    await http()
      .post(api('/admin/storefront-content-standards'))
      .set('Authorization', platformAdministrator)
      .send(wording)
      .expect(409);
    // The deployment has not named it, so the placeholder stays in force.
    expect(
      (
        (await http().get(api('/storefront-content-standard')).expect(200))
          .body as StorefrontContentStandardView
      ).version,
    ).toBe('placeholder-2026-12');
  });
});
