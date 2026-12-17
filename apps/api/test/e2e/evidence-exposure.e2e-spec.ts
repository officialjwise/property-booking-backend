import { randomUUID } from 'node:crypto';
import {
  AppealStatus,
  ModeratedContentType,
  ModerationAction,
  PlatformRole,
  ReportReason,
  VerificationSubjectType,
  type AgentProfileView,
  type AppealView,
  type CursorPage,
  type EvidenceAccessGrantView,
  type ModerationDecisionView,
  type ModerationFlagView,
  type StorefrontAssetView,
  type StorefrontRevisionView,
} from '@officialjwise/property-booking-contracts';
import { buildOpenApiDocument } from '../../src/bootstrap/swagger';
import { getTestDataSource } from '../database-harness';
import { jpegWithLocation, pdf } from '../support/evidence-files';
import { api, bootHttp, userIdOf, type HttpHarness } from '../support/http-harness';
import {
  activeOrganizationOverHttp,
  approveOverHttp,
  signedUpOverHttp,
  staffOverHttp,
  submittedCaseOverHttp,
} from '../support/http-trust-flows';

/**
 * INV-D7 and TRU-014: identity evidence and title documents never reach a
 * public, partner, index or moderator surface.
 *
 * The world holds all three kinds of evidence this phase stores: a
 * registration certificate behind an approved organization, a member's
 * identity document carrying location (opened by an officer through a
 * logged link), and a title deed behind an approved property authority. It
 * also holds a moderation history about the same organization. Then every
 * read the API offers, taken from the generated OpenAPI document, is made
 * as an anonymous caller and as a moderator with every identifier filled in
 * from that world, and no answer may carry the evidence, anything read from
 * it, or the means to reach it. The outbox, which is what a search index,
 * partner feed or analytics consumer would be fed from, is held to the same
 * test, and no operation except the applicant's and officer's own may even
 * describe evidence in its schema.
 */
describe('INV-D7: evidence never reaches a public, partner, index or moderator surface (e2e)', () => {
  let harness: HttpHarness;
  let moderator: string;
  /** Everything that would show evidence had leaked. */
  const secrets: string[] = [];
  const ids: Record<string, string> = {};
  const query: Record<string, string> = {};

  beforeAll(async () => {
    harness = await bootHttp();
    await harness.reset();
    const database = await getTestDataSource();
    const marker = `PMTP-INV-D7-${randomUUID()}`;

    const administrator = await signedUpOverHttp(harness, 'admin@agency.test');
    const administratorId = await userIdOf(harness, {
      accessToken: administrator.slice('Bearer '.length),
    });
    const officer = await staffOverHttp(
      harness,
      'officer@platform.test',
      PlatformRole.VerificationOfficer,
    );
    moderator = await staffOverHttp(harness, 'moderator@platform.test', PlatformRole.Moderator);
    const secondModerator = await staffOverHttp(
      harness,
      'second.moderator@platform.test',
      PlatformRole.Moderator,
    );
    const reporter = await signedUpOverHttp(harness, 'reporter@public.test');

    // A registration certificate behind the organization's approval.
    const { organization, legalCaseId } = await activeOrganizationOverHttp(
      harness,
      administrator,
      officer,
      'Accra Homes',
      pdf(`${marker} certificate of incorporation`),
    );
    // A member's identity document, carrying location, opened by the officer.
    const identity = await submittedCaseOverHttp(
      harness,
      administrator,
      organization.id,
      VerificationSubjectType.IndividualIdentity,
      administratorId,
      { kind: 'identity_document', file: jpegWithLocation(), contentType: 'image/jpeg' },
    );
    await harness
      .http()
      .post(api(`/verification-cases/${identity.caseId}/claims`))
      .set('Authorization', officer)
      .expect(201);
    const grant = (
      await harness
        .http()
        .post(api(`/verification-evidence/${identity.evidenceId}/access-grants`))
        .set('Authorization', officer)
        .expect(201)
    ).body as EvidenceAccessGrantView;
    // A title deed behind the organization's authority over a property it owns.
    const propertyId = randomUUID();
    await database.query(
      `INSERT INTO properties (id, organization_id, created_by, created_at) VALUES ($1, $2, $3, now())`,
      [propertyId, organization.id, administratorId],
    );
    const title = await submittedCaseOverHttp(
      harness,
      administrator,
      organization.id,
      VerificationSubjectType.PropertyAuthority,
      propertyId,
      { kind: 'title_document', file: pdf(`${marker} title deed`), contentType: 'application/pdf' },
    );
    await approveOverHttp(harness, officer, title.caseId);

    // A moderation history about the same organization: reported, taken
    // down, appealed, and restored by a second moderator.
    await harness
      .http()
      .post(api('/content-reports'))
      .set('Authorization', reporter)
      .send({
        contentType: ModeratedContentType.Profile,
        contentId: organization.id,
        reason: ReportReason.PersonalData,
      })
      .expect(201);
    const [flag] = (
      (
        await harness
          .http()
          .get(api('/moderation-queue'))
          .set('Authorization', moderator)
          .expect(200)
      ).body as CursorPage<ModerationFlagView>
    ).items;
    await harness
      .http()
      .post(api(`/moderation-flags/${flag!.id}/claims`))
      .set('Authorization', moderator)
      .expect(201);
    const decision = (
      await harness
        .http()
        .post(api(`/moderation-flags/${flag!.id}/decisions`))
        .set('Authorization', moderator)
        .send({ action: ModerationAction.TakeDown, reason: 'Shows a private phone number.' })
        .expect(201)
    ).body as ModerationDecisionView;
    const appeal = (
      await harness
        .http()
        .post(api(`/moderation-decisions/${decision.id}/appeals`))
        .set('Authorization', administrator)
        .send({ statement: 'The number is our office line.' })
        .expect(201)
    ).body as AppealView;
    await harness
      .http()
      .post(api(`/moderation-appeals/${appeal.id}/decisions`))
      .set('Authorization', secondModerator)
      .send({ outcome: AppealStatus.Overturned, reason: 'An office line, published by them.' })
      .expect(201);
    await harness.deliverOutbox();

    // A public storefront for the same organization (ADS-001): in a market
    // that licenses agencies it needs a verified licence to show, which adds
    // a licence certificate to the evidence the sweep must not find.
    const profile = (
      await harness
        .http()
        .put(api(`/organizations/${organization.id}/agent-profiles/${administratorId}`))
        .set('Authorization', administrator)
        .send({
          licenceNumber: 'REAC/B/2026/31',
          licenceClass: 'broker',
          issuingAuthority: 'Real Estate Agency Council',
          licenceExpiresOn: '2030-12-31',
        })
        .expect(200)
    ).body as AgentProfileView;
    const licence = await submittedCaseOverHttp(
      harness,
      administrator,
      organization.id,
      VerificationSubjectType.AgencyLicence,
      profile.id,
      {
        kind: 'licence_certificate',
        file: pdf(`${marker} practising licence`),
        contentType: 'application/pdf',
      },
    );
    await approveOverHttp(harness, officer, licence.caseId);
    await harness
      .http()
      .post(api(`/organizations/${organization.id}/storefront`))
      .set('Authorization', administrator)
      .send({ slug: 'accra-homes' })
      .expect(201);
    const logo = (
      await harness
        .http()
        .post(api(`/organizations/${organization.id}/storefront/logos`))
        .set('Authorization', administrator)
        .attach('file', jpegWithLocation(), { filename: 'logo.jpg', contentType: 'image/jpeg' })
        .expect(201)
    ).body as StorefrontAssetView;
    const revision = (
      await harness
        .http()
        .post(api(`/organizations/${organization.id}/storefront/revisions`))
        .set('Authorization', administrator)
        .send({
          tagline: 'Homes to rent and buy across Greater Accra',
          about: 'Long-term rentals and homes for sale in Accra.',
          logoAssetId: logo.id,
        })
        .expect(201)
    ).body as StorefrontRevisionView;
    await harness
      .http()
      .post(api(`/storefront-revisions/${revision.id}/decisions`))
      .set('Authorization', moderator)
      .send({ outcome: 'approved', reason: 'Meets the content standard.' })
      .expect(201);
    await harness.deliverOutbox();

    const evidence = await database.query<
      Array<{ id: string; storage_key: string | null; sha256: string }>
    >(`SELECT id, storage_key, sha256 FROM verification_evidence`);
    expect(evidence).toHaveLength(4);
    const grants = await database.query<Array<{ id: string }>>(
      `SELECT id FROM evidence_access_grants`,
    );
    const link = new URL(grant.url);
    secrets.push(
      marker,
      'GPSLatitude',
      link.searchParams.get('signature')!,
      ...evidence.flatMap((row) => [
        row.id,
        row.sha256,
        ...(row.storage_key ? [row.storage_key] : []),
      ]),
      ...grants.map((row) => row.id),
      // Field names and kinds that only an evidence record carries.
      'storageKey',
      'storage_key',
      'sha256',
      'identity_document',
      'title_document',
      'registration_certificate',
    );

    Object.assign(ids, {
      organizationId: organization.id,
      caseId: legalCaseId,
      evidenceId: identity.evidenceId,
      flagId: flag!.id,
      decisionId: decision.id,
      appealId: appeal.id,
      userId: administratorId,
      slug: 'accra-homes',
      assetId: logo.id,
      revisionId: revision.id,
    });
    Object.assign(query, {
      organizationId: organization.id,
      propertyId,
      intent: 'sale',
      // A real grant with a forged signature: the evidence route must answer nothing.
      grant: grants[0]!.id,
      expires: String(Date.now() + 60_000),
      signature: 'f'.repeat(64),
    });
  });

  afterAll(async () => {
    await harness.close();
  });

  interface Operation {
    readonly key: string;
    readonly path: string;
    readonly parameters: ReadonlyArray<{ name: string; in: string; required?: boolean }>;
  }

  function reads(): Operation[] {
    const document = buildOpenApiDocument(harness.app);
    return Object.entries(document.paths).flatMap(([path, item]) =>
      item.get
        ? [
            {
              key: `GET ${path}`,
              path,
              parameters: (item.get.parameters ?? []) as Operation['parameters'],
            },
          ]
        : [],
    );
  }

  function urlFor(operation: Operation): string {
    const path = operation.path.replace(
      /\{(\w+)\}/g,
      (_, name: string) => ids[name] ?? randomUUID(),
    );
    const search = new URLSearchParams();
    for (const parameter of operation.parameters) {
      if (parameter.in === 'query' && parameter.required && query[parameter.name] !== undefined) {
        search.set(parameter.name, query[parameter.name]!);
      }
    }
    const rendered = search.toString();
    return rendered ? `${path}?${rendered}` : path;
  }

  async function sweep(as: string | null) {
    const answers: Array<{ key: string; status: number; text: string }> = [];
    for (const operation of reads()) {
      const request = harness.http().get(urlFor(operation));
      const response = await (as ? request.set('Authorization', as) : request);
      answers.push({ key: operation.key, status: response.status, text: response.text ?? '' });
    }
    return answers;
  }

  function leaks(answers: ReadonlyArray<{ key: string; text: string }>) {
    return answers.flatMap(({ key, text }) =>
      secrets.filter((secret) => text.includes(secret)).map((secret) => `${key}: ${secret}`),
    );
  }

  it('reaches no public read', async () => {
    const answers = await sweep(null);

    expect(leaks(answers)).toEqual([]);
    // The sweep reached a populated public surface, not only refusals.
    expect(answers.find((answer) => answer.key.endsWith('/public-profile'))).toMatchObject({
      status: 200,
    });
    expect(
      answers.find((answer) => answer.key.endsWith('/verification-evidence/{evidenceId}/content')),
    ).toMatchObject({ status: 404 });
    // The storefront, its listings and its logo are public, and were read (ADS-001).
    for (const route of [
      'GET /api/v1/storefronts/{slug}',
      'GET /api/v1/storefronts/{slug}/listings',
      'GET /api/v1/storefronts/{slug}/assets/{assetId}',
    ]) {
      expect(answers.find((answer) => answer.key === route)).toMatchObject({ status: 200 });
    }
  });

  it('reaches no moderator read, and every verification route refuses a moderator', async () => {
    const answers = await sweep(moderator);

    expect(leaks(answers)).toEqual([]);
    expect(
      answers
        .filter((answer) => answer.key.startsWith('GET /api/v1/verification-'))
        .filter((answer) => answer.status !== 403 && answer.status !== 404),
    ).toEqual([]);
    // The moderator's own surfaces answered, so there was something to leak into.
    for (const route of [
      'GET /api/v1/moderation-flags/{flagId}',
      'GET /api/v1/organizations/{organizationId}/moderation-decisions',
      'GET /api/v1/organizations/{organizationId}/public-profile',
    ]) {
      expect(answers.find((answer) => answer.key === route)).toMatchObject({ status: 200 });
    }
  });

  it('reaches no event a search index, partner feed or analytics consumer would be fed', async () => {
    const database = await getTestDataSource();
    const events = await database.query<Array<{ event_type: string; payload: string }>>(
      `SELECT event_type, payload::text AS payload FROM outbox_events`,
    );

    expect(events.length).toBeGreaterThan(0);
    expect(leaks(events.map((event) => ({ key: event.event_type, text: event.payload })))).toEqual(
      [],
    );
  });

  it('is described by no schema except the applicant’s and officer’s own routes', () => {
    const document = buildOpenApiDocument(harness.app);
    const schemas = (document.components?.schemas ?? {}) as Record<string, unknown>;
    const EVIDENCE_SCHEMAS = new Set(['EvidenceViewDto', 'EvidenceAccessGrantViewDto']);

    const reachable = (root: unknown): Set<string> => {
      const seen = new Set<string>();
      const pending = [JSON.stringify(root)];
      while (pending.length > 0) {
        for (const match of pending.pop()!.matchAll(/#\/components\/schemas\/(\w+)/g)) {
          const name = match[1]!;
          if (!seen.has(name)) {
            seen.add(name);
            pending.push(JSON.stringify(schemas[name] ?? {}));
          }
        }
      }
      return seen;
    };

    const describing: string[] = [];
    for (const [path, item] of Object.entries(document.paths)) {
      for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
        const operation = item[method];
        if (operation && [...reachable(operation)].some((name) => EVIDENCE_SCHEMAS.has(name))) {
          describing.push(`${method.toUpperCase()} ${path}`);
        }
      }
    }

    expect(describing.sort()).toEqual([
      'GET /api/v1/verification-cases/{caseId}/evidence',
      'POST /api/v1/verification-cases/{caseId}/evidence',
      'POST /api/v1/verification-evidence/{evidenceId}/access-grants',
    ]);
  });

  it('offers other modules, and so every future feed, index and analytics consumer, nothing that reads evidence', async () => {
    // The only way into the verification module is its public file (the
    // module-boundary lint rule). Pinned here, so an export that could
    // reach evidence is a reviewed change to this test.
    const surface = await import('../../src/modules/verification/public');

    // Phase 3 added five, reviewed: media reuses the module's file handling.
    // Each works only on bytes handed to it and none can open the evidence
    // store: `detectEvidenceType` and `stripImageMetadata` are pure functions
    // of a buffer, `MalformedImageError` is an error class, and the two
    // scanners scan the buffer they are given. The back office added
    // `verificationWaiting`, reviewed: it returns how many cases wait and since
    // when, a number and a time, and reads the cases table alone.
    expect(Object.keys(surface).sort()).toEqual([
      'ApprovalEnder',
      'FailClosedMalwareScanner',
      'MalformedImageError',
      'SignatureMalwareScanner',
      'VERIFICATION_AGGREGATE',
      'VERIFICATION_ENTITIES',
      'VerificationEvent',
      'VerificationModule',
      'VerificationQueries',
      'VerificationSubjectRegistry',
      'detectEvidenceType',
      'stripImageMetadata',
      'summarise',
      'verificationWaiting',
    ]);
  });
});
