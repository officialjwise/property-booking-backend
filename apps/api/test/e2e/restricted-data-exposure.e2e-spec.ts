import { randomUUID } from 'node:crypto';
import {
  EvidenceKind,
  Header,
  PartnerFeedChangeKind,
  PlatformRole,
  type PartnerFeedPage,
} from '@officialjwise/property-booking-contracts';
import { buildOpenApiDocument } from '../../src/bootstrap/swagger';
import { truncateAll } from '../database-harness';
import {
  catalogueWorld,
  moderatorOf,
  publish,
  readyListing,
  type CatalogueWorld,
} from '../support/catalogue-flows';
import { api } from '../support/http-harness';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import { staffPerson } from '../support/organization-flows';
import { contractedPartner, syncFeeds, type Partner } from '../support/partner-flows';
import { entitled } from '../support/subscription-flows';

const START = '2027-05-03T09:00:00.000Z';

/** Columns that hold a payment detail, wherever a migration put them. */
const PAYMENT_COLUMNS = ['provider_reference', 'provider_event_id', 'account_holder'];

/** Names that only an evidence record or a payment record carries. */
const RESTRICTED_NAMES = [
  'storageKey',
  'storage_key',
  'providerReference',
  'provider_reference',
  'providerEventId',
  'provider_event_id',
  'accountHolder',
  'account_holder',
  'accountEnding',
  'account_ending',
  'institutionCode',
  'institution_code',
  // Every kind of evidence but `other`, a word any text may hold.
  ...Object.values(EvidenceKind).filter((kind) => kind !== EvidenceKind.Other),
];

/**
 * INV-D7 as the specification states it: identity evidence, title documents
 * and payment details never appear in a public, partner, index or moderator
 * surface.
 *
 * Phase 2's sweep (`evidence-exposure.e2e-spec.ts`) holds a world with every
 * kind of evidence but no listing, so the search index and the partner feed
 * had nothing in them to leak into, and it did not look for payment details,
 * which the row had left out of the statement. This world has all of it at
 * once: organizations verified on evidence and a title deed behind the
 * property; a listing published, in the search index and in a partner's
 * feed; a subscription paid in the sandbox, which stores its provider's
 * reference and event; and a payout destination as the dormant guest-payment
 * path stored them (ADR-0010).
 *
 * What would show a leak is read from the database, not listed by hand:
 * every value of every column a payment detail lives in, wherever a
 * migration put it, every evidence record's id, hash and storage key, and
 * the names only those records carry. Then every read in the generated API
 * document is made anonymously and as a moderator, the partner surface is
 * read with a live key of full scope, and the outbox, the search documents
 * and the partner feed's own tables are read whole. None may hold any of it.
 */
describe('INV-D7: evidence and payment details reach no public, partner, index or moderator surface (e2e)', () => {
  let harness: HttpApplicationHarness;
  let world: CatalogueWorld;
  let moderator: string;
  let partner: Partner;
  /** Everything that would show evidence or a payment detail had leaked. */
  const secrets: string[] = [];
  const ids: Record<string, string> = {};
  const query: Record<string, string> = {};

  beforeAll(async () => {
    harness = await bootHttpApplication(START);
    await truncateAll(harness.dataSource);
    harness.clock.set(START);
    world = await catalogueWorld(harness);
    const listingModerator = await moderatorOf(harness);
    const listingId = await readyListing(harness, world, listingModerator, 'owner');
    await publish(harness, world.owner, listingId);

    // A subscription granting feed access, paid in the sandbox.
    const subscription = await entitled(harness, world.owner, world.ownerOrganization);
    expect(subscription).not.toBeNull();
    // A payout destination, as the dormant guest-payment path stored one.
    const marker = `PMTP-INV-D7-${randomUUID()}`;
    await harness.dataSource.query(
      `INSERT INTO payout_beneficiaries
         (id, organization_id, version, method, account_holder, institution_code,
          account_ending, provider_reference, status, created_by, created_at)
       VALUES ($1, $2, 1, 'bank_account', $3, 'GCB', '4821', $4, 'current', $5, now())`,
      [
        randomUUID(),
        world.ownerOrganization,
        `${marker} account holder`,
        `${marker}-beneficiary`,
        world.owner.userId,
      ],
    );
    partner = await contractedPartner(harness, { legalName: 'Sweep Partner Ltd' });
    await syncFeeds(harness);
    await harness.deliverOutbox();
    // Signed in last, so the clock's moves above leave the token live.
    moderator = `Bearer ${
      (await staffPerson(harness, 'sweep.moderator@platform.test', [PlatformRole.Moderator]))
        .accessToken
    }`;

    const evidence = await harness.dataSource.query<Array<{ value: string }>>(
      `SELECT id::text AS value FROM verification_evidence
       UNION SELECT sha256 FROM verification_evidence
       UNION SELECT storage_key FROM verification_evidence WHERE storage_key IS NOT NULL
       UNION SELECT id::text FROM evidence_access_grants`,
    );
    // The organizations' and the property's evidence.
    expect(evidence.length).toBeGreaterThanOrEqual(4);
    const columns = await harness.dataSource.query<
      Array<{ table_name: string; column_name: string }>
    >(
      `SELECT c.table_name, c.column_name
         FROM information_schema.columns c
         JOIN information_schema.tables t
           ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
          AND c.column_name = ANY($1)`,
      [PAYMENT_COLUMNS],
    );
    const payment = new Set<string>();
    for (const { table_name: table, column_name: column } of columns) {
      const rows = await harness.dataSource.query<Array<{ value: string }>>(
        `SELECT DISTINCT "${column}"::text AS value FROM "${table}" WHERE "${column}" IS NOT NULL`,
      );
      for (const { value } of rows) {
        payment.add(value);
      }
    }
    // The subscription invoice's provider reference and its event, and the
    // payout destination's holder and reference, at least.
    expect(payment.size).toBeGreaterThanOrEqual(4);
    expect([...payment].filter((value) => value.length < 8)).toEqual([]);
    secrets.push(marker, ...evidence.map((row) => row.value), ...payment, ...RESTRICTED_NAMES);

    Object.assign(ids, {
      organizationId: world.ownerOrganization,
      listingId,
      propertyId: world.dwellingId,
      unitId: world.dwellingUnitId,
      mandateId: world.mandateId,
      userId: world.owner.userId,
      invoiceId: subscription!.openInvoiceId!,
      partnerId: partner.id,
      credentialId: partner.credentialId,
    });
    Object.assign(query, {
      organizationId: world.ownerOrganization,
      propertyId: world.dwellingId,
      intent: 'long_term_rent',
      from: '2027-06-01',
      until: '2027-06-10',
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

  it('reaches no public read, the search results included', async () => {
    const answers = await sweep(null);

    expect(leaks(answers)).toEqual([]);
    // The listing was public and found, so there was something to leak into.
    for (const route of [
      'GET /api/v1/published-listings/{listingId}',
      'GET /api/v1/published-listings',
    ]) {
      expect(answers.find((answer) => answer.key === route)).toMatchObject({ status: 200 });
    }
    const found = answers.find((answer) => answer.key === 'GET /api/v1/published-listings')!;
    expect(found.text).toContain(ids.listingId);
  });

  it('reaches no moderator read', async () => {
    const answers = await sweep(moderator);

    expect(leaks(answers)).toEqual([]);
    expect(
      answers.find((answer) => answer.key === 'GET /api/v1/published-listings/{listingId}'),
    ).toMatchObject({ status: 200 });
  });

  it('reaches no partner read, made with a live key of full scope', async () => {
    const answers: Array<{ key: string; status: number; text: string }> = [];
    for (const route of [
      '/partner/listing-changes',
      '/partner/profile',
      '/partner/referral-report',
    ]) {
      const response = await harness.http().get(api(route)).set(Header.PartnerKey, partner.key);
      answers.push({ key: `GET ${route}`, status: response.status, text: response.text ?? '' });
    }

    expect(leaks(answers)).toEqual([]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);
    // The listing was in the feed, with every field the catalogue offers.
    const page = JSON.parse(answers[0]!.text) as PartnerFeedPage;
    expect(
      page.items
        .filter((item) => item.change === PartnerFeedChangeKind.Upsert)
        .map((item) => item.listingId),
    ).toEqual([ids.listingId]);
    // And nothing the feed is served from holds any of it either.
    const stored = await harness.dataSource.query<Array<{ text: string }>>(
      `SELECT t::text AS text FROM partner_feed_changes t
       UNION ALL SELECT t::text FROM partner_feed_items t`,
    );
    expect(stored.length).toBeGreaterThan(0);
    expect(leaks(stored.map(({ text }) => ({ key: 'partner feed tables', text })))).toEqual([]);
  });

  it('reaches no search document', async () => {
    const documents = await harness.dataSource.query<Array<{ text: string }>>(
      `SELECT t::text AS text FROM search_documents t`,
    );

    expect(documents.length).toBeGreaterThan(0);
    expect(leaks(documents.map(({ text }) => ({ key: 'search_documents', text })))).toEqual([]);
  });

  it('reaches no event a search index, partner feed or analytics consumer would be fed', async () => {
    const events = await harness.dataSource.query<Array<{ event_type: string; payload: string }>>(
      `SELECT event_type, payload::text AS payload FROM outbox_events`,
    );

    // The subscription's payment is among them.
    expect(events.map((event) => event.event_type)).toContain('subscription.invoice_paid');
    expect(leaks(events.map((event) => ({ key: event.event_type, text: event.payload })))).toEqual(
      [],
    );
  });
});
