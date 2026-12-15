import { randomUUID } from 'node:crypto';
import {
  AnalyticsDepth,
  AnalyticsEventName,
  ErrorCode,
  LedgerAccountType,
  LedgerPostingKind,
  ListingIntent,
  MetricName,
  MetricTimeZone,
  MetricTransactionType,
  MetricUnit,
  OrganizationRole,
  PlatformRole,
  PriceBasis,
  ReservationDecision,
  asCurrencyCode,
  type MetricFigure,
  type OrganizationAnalyticsView,
} from '@officialjwise/property-booking-contracts';
import { AnalyticsRecorder } from '../../src/modules/analytics/application/analytics-recorder';
import {
  GetOrganizationAnalyticsUseCase,
  GetPlatformRevenueUseCase,
  type AnalyticsPeriod,
} from '../../src/modules/analytics/application/analytics.use-cases';
import {
  TAXONOMY,
  type TaxonomyEntry,
} from '../../src/modules/analytics/domain/analytics-taxonomy';
import type { UserSubject } from '../../src/modules/authorization/public';
import { Ledger, credit, debit, platformAccount } from '../../src/modules/ledger/public';
import { OutboxService, type OutboxEventEntity } from '../../src/modules/outbox/public';
import { truncateAll } from '../database-harness';
import { publish, readyListing } from '../support/catalogue-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { enquire, type LeadWorld } from '../support/lead-flows';
import { addMember, person, staffPerson } from '../support/organization-flows';
import {
  STAY_START,
  decideRequest,
  localDay,
  requestStay,
  stayWorld,
  type StayWorld,
} from '../support/stay-flows';
import { EVERYTHING, entitled } from '../support/subscription-flows';
import { confirmedViewing } from '../support/viewing-flows';

interface Refusal {
  readonly code?: string;
  readonly constraint?: string;
}

interface EventRow {
  readonly id: string;
  readonly name: string;
  readonly version: number;
  readonly source_event_id: string;
  readonly correlation_id: string;
  readonly subject_kind: string;
  readonly subject_pseudonym: string | null;
  readonly organization_id: string;
  readonly properties: Record<string, unknown>;
}

/** 2027-03-01T09:00Z. The property is in Africa/Accra, on UTC all year. */
const START = STAY_START;
const DAY_MS = 86_400_000;
const MARCH: AnalyticsPeriod = { from: '2027-03-01', until: '2027-04-01' };
const TRIGGERS = TAXONOMY.map((entry) => entry.trigger);

/**
 * Phase 8 slice 5: analytics (ANL-001 to ANL-010, ANL-012, ANL-013,
 * ANL-019). Events are derived from committed domain events, one declared
 * property at a time, once each; the figures an organization sees are its
 * own, each one metric of one transaction type with its written
 * definition; and the platform's revenue is read from the ledger, one
 * currency at a time.
 */
describe('analytics: a closed taxonomy, derived from committed events, and written metrics (ANL-001 to ANL-019)', () => {
  let harness: ApplicationHarness;
  let world: StayWorld & LeadWorld;
  let agent: UserSubject;
  let guest: UserSubject;
  let seeker: UserSubject;

  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const refusalOf = async (work: () => Promise<unknown>): Promise<Refusal> => {
    try {
      await work();
    } catch (error) {
      return (error as { driverError?: Refusal }).driverError ?? (error as Refusal);
    }
    throw new Error('expected a refusal, and the work succeeded');
  };
  const events = () =>
    query<EventRow[]>(`SELECT * FROM analytics_events ORDER BY occurred_at, name, id`);
  const tally = (rows: readonly EventRow[]) =>
    rows.reduce<Record<string, number>>((counts, row) => {
      counts[row.name] = (counts[row.name] ?? 0) + 1;
      return counts;
    }, {});
  const entryOf = (name: AnalyticsEventName): TaxonomyEntry =>
    TAXONOMY.find((entry) => entry.name === name)!;
  /** What the outbox hands a handler: the event as delivered. */
  const delivered = (entry: TaxonomyEntry, payload: Record<string, unknown>) =>
    ({
      id: randomUUID(),
      aggregateType: 'test',
      aggregateId: randomUUID(),
      eventType: entry.trigger,
      payload,
      correlationId: randomUUID(),
    }) as unknown as OutboxEventEntity;
  const enquiryPayload = (enquiryId: string = randomUUID()) => ({
    enquiryId,
    leadId: randomUUID(),
    listingId: world.rentListingId,
    organizationId: world.agency,
    seekerUserId: seeker.userId,
    intent: ListingIntent.LongTermRent,
    newLead: true,
    at: harness.clock.now().toISOString(),
  });
  const analytics = (
    subject: UserSubject,
    organizationId: string = world.agency,
    period: AnalyticsPeriod = MARCH,
  ): Promise<OrganizationAnalyticsView> =>
    harness.moduleRef.get(GetOrganizationAnalyticsUseCase).execute(subject, organizationId, period);
  const figureOf = (
    view: { readonly figures: readonly MetricFigure[] },
    metric: MetricName,
    transactionType: MetricTransactionType,
  ): MetricFigure => {
    const found = view.figures.filter(
      (figure) => figure.metric === metric && figure.transactionType === transactionType,
    );
    expect(found).toHaveLength(1);
    return found[0]!;
  };
  const valueOf = (
    view: OrganizationAnalyticsView,
    metric: MetricName,
    transactionType: MetricTransactionType,
  ) => figureOf(view, metric, transactionType).value;

  beforeAll(async () => {
    harness = await bootApplication(START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(START);
    // The agency lists the dwelling three ways: a short stay, a long-term
    // rent and a sale, all published.
    const stay = await stayWorld(harness);
    const rentListingId = await readyListing(harness, stay, stay.moderator, 'agency');
    await publish(harness, stay.agent, rentListingId);
    const saleListingId = await readyListing(harness, stay, stay.moderator, 'agency', {
      intent: ListingIntent.Sale,
      title: 'Three-bedroom house for sale in Airport Residential',
      price: {
        amount: { amountMinor: 2_450_000_00, currency: asCurrencyCode('GHS') },
        basis: PriceBasis.TotalSalePrice,
      },
    });
    await publish(harness, stay.agent, saleListingId);
    world = {
      ...stay,
      rentListingId,
      saleListingId,
      seeker: await person(harness, 'seeker@public.test'),
    };
    agent = await world.agent.subject();
    guest = await world.guest.subject();
    seeker = await world.seeker.subject();
    await harness.deliverOutbox();
  });

  /* ========================================================== derivation */

  it('records one event for each committed fact of the taxonomy, built from its declared properties alone, with the person pseudonymised (ANL-001 to ANL-004)', async () => {
    const enquiry = await enquire(
      harness,
      seeker,
      world.rentListingId,
      'Is the garden fenced? Our dog Biscuit likes to wander.',
    );
    const requested = await requestStay(
      harness,
      guest,
      world.listingId,
      localDay(harness, 10),
      localDay(harness, 13),
    );
    await decideRequest(harness, agent, requested, ReservationDecision.Accept);
    await harness.deliverOutbox();

    const rows = await events();
    expect(tally(rows)).toEqual({
      [AnalyticsEventName.ListingPublished]: 3,
      [AnalyticsEventName.EnquiryReceived]: 1,
      [AnalyticsEventName.BookingRequested]: 1,
      [AnalyticsEventName.BookingAccepted]: 1,
    });
    for (const row of rows) {
      const entry = entryOf(row.name as AnalyticsEventName);
      expect(row.version).toBe(entry.version);
      expect(row.organization_id).toBe(world.agency);
      // ANL-004: the declared properties and nothing else.
      expect(Object.keys(row.properties).sort()).toEqual(Object.keys(entry.properties).sort());
      // ANL-003: the correlation id of the domain event it came from.
      const [source] = await query<Array<{ correlation_id: string; event_type: string }>>(
        `SELECT correlation_id, event_type FROM outbox_events WHERE id = $1`,
        [row.source_event_id],
      );
      expect(source).toEqual({ correlation_id: row.correlation_id, event_type: entry.trigger });
    }

    const enquired = rows.find((row) => row.name === AnalyticsEventName.EnquiryReceived)!;
    expect(enquired.properties).toEqual({
      enquiryId: enquiry.enquiry.id,
      leadId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      listingId: world.rentListingId,
      intent: ListingIntent.LongTermRent,
      newLead: true,
    });
    // ANL-003: the person who acted is a pseudonym, which only
    // analytics_subjects links to the account.
    const [subject] = await query<Array<{ pseudonym: string }>>(
      `SELECT pseudonym FROM analytics_subjects WHERE user_id = $1`,
      [seeker.userId],
    );
    expect(enquired.subject_kind).toBe('user');
    expect(enquired.subject_pseudonym).toBe(subject!.pseudonym);
    expect(subject!.pseudonym).not.toBe(seeker.userId);
    // One pseudonym names one person, never two.
    const stranger = await person(harness, 'stranger@public.test');
    expect(
      await refusalOf(() =>
        query(
          `INSERT INTO analytics_subjects (user_id, pseudonym, created_at) VALUES ($1, $2, $3)`,
          [stranger.userId, subject!.pseudonym, harness.clock.now()],
        ),
      ),
    ).toMatchObject({ code: '23505', constraint: 'analytics_subjects_pseudonym_once' });

    const asked = rows.find((row) => row.name === AnalyticsEventName.BookingRequested)!;
    const accepted = rows.find((row) => row.name === AnalyticsEventName.BookingAccepted)!;
    const stay = {
      bookingId: requested.booking.id,
      listingId: world.listingId,
      arrival: localDay(harness, 10),
      departure: localDay(harness, 13),
    };
    expect(asked).toMatchObject({ subject_kind: 'user', properties: stay });
    expect(asked.subject_pseudonym).not.toBe(enquired.subject_pseudonym);
    expect(accepted).toMatchObject({
      subject_kind: 'organization',
      subject_pseudonym: null,
      properties: stay,
    });

    // ANL-004: no message body, and no account id, reached analytics.
    const [{ text }] = (await query<Array<{ text: string }>>(
      `SELECT coalesce(string_agg(to_jsonb(e)::text, ' '), '') AS text FROM analytics_events e`,
    )) as [{ text: string }];
    for (const forbidden of [
      'Biscuit',
      'garden',
      seeker.userId,
      guest.userId,
      agent.userId,
      'seeker@public.test',
    ]) {
      expect(text).not.toContain(forbidden);
    }
  });

  it('records nothing the database did not commit, and nothing outside the taxonomy, which the database holds closed (ANL-001, ANL-002, ANL-005)', async () => {
    const before = await events();
    expect(tally(before)).toEqual({ [AnalyticsEventName.ListingPublished]: 3 });
    // A refused enquiry announced nothing: a short stay is reserved, never enquired about.
    await expect(enquire(harness, seeker, world.listingId)).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
    // A fact announced by a transaction that then rolled back never reaches analytics.
    await expect(
      harness.dataSource.transaction(async (manager) => {
        await harness.moduleRef.get(OutboxService).publish(
          {
            aggregateType: 'lead',
            aggregateId: randomUUID(),
            eventType: 'lead.enquiry_received',
            payload: enquiryPayload(),
          },
          manager,
        );
        throw new Error('the enquiry failed after announcing itself');
      }),
    ).rejects.toThrow('the enquiry failed after announcing itself');
    await harness.deliverOutbox();
    expect(await events()).toEqual(before);
    // Everything else the world announced was delivered, and recorded nothing.
    const [{ others }] = (await query<Array<{ others: number }>>(
      `SELECT count(*)::int AS others FROM outbox_events
        WHERE status = 'delivered' AND event_type <> ALL($1::text[])`,
      [TRIGGERS],
    )) as [{ others: number }];
    expect(others).toBeGreaterThan(10);

    // The database refuses a name, or a version, the taxonomy does not hold,
    // a person without a pseudonym, and any change to a recorded event.
    const insert = (overrides: Record<string, unknown>) => {
      const row: Record<string, unknown> = {
        id: randomUUID(),
        name: AnalyticsEventName.ListingPublished,
        version: 1,
        occurred_at: harness.clock.now(),
        recorded_at: harness.clock.now(),
        source_event_id: randomUUID(),
        correlation_id: randomUUID(),
        subject_kind: 'organization',
        subject_pseudonym: null,
        organization_id: world.agency,
        properties: JSON.stringify({ listingId: world.rentListingId }),
        ...overrides,
      };
      const columns = Object.keys(row);
      return query(
        `INSERT INTO analytics_events (${columns.join(', ')})
         VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
        Object.values(row),
      );
    };
    for (const [name, version] of [
      ['page_viewed', 1],
      [AnalyticsEventName.EnquiryReceived, 2],
    ] as const) {
      expect(await refusalOf(() => insert({ name, version }))).toMatchObject({
        code: '23514',
        constraint: 'analytics_events_in_taxonomy',
      });
    }
    for (const overrides of [
      { subject_kind: 'user', subject_pseudonym: null },
      { subject_kind: 'organization', subject_pseudonym: randomUUID() },
      { subject_kind: 'agent', subject_pseudonym: null },
    ]) {
      expect(await refusalOf(() => insert(overrides))).toMatchObject({
        code: '23514',
        constraint: 'analytics_events_subject_valid',
      });
    }
    expect(await refusalOf(() => insert({ properties: '[]' }))).toMatchObject({
      code: '23514',
      constraint: 'analytics_events_properties_object',
    });
    for (const statement of [
      `UPDATE analytics_events SET properties = '{}'::jsonb`,
      `UPDATE analytics_events SET occurred_at = occurred_at + interval '1 day'`,
      `DELETE FROM analytics_events`,
    ]) {
      expect(await refusalOf(() => query(statement))).toMatchObject({
        code: '23514',
        constraint: 'analytics_events_append_only',
      });
    }
    expect(await events()).toEqual(before);
  });

  it('records a fact once, however often it is delivered and whatever races, and never in part (ANL-006)', async () => {
    await enquire(harness, seeker, world.rentListingId);
    await harness.deliverOutbox();
    const recorded = await events();
    expect(tally(recorded)[AnalyticsEventName.EnquiryReceived]).toBe(1);

    // Every event of the taxonomy delivered again: nothing new.
    await query(
      `UPDATE outbox_events
          SET status = 'pending', attempts = 0, available_at = now(), delivered_at = NULL
        WHERE event_type = ANY($1::text[])`,
      [TRIGGERS],
    );
    await harness.deliverOutbox();
    expect(await events()).toEqual(recorded);

    // The same fact delivered eight times at once, in eight rounds: one event each.
    const recorder = harness.moduleRef.get(AnalyticsRecorder);
    const entry = entryOf(AnalyticsEventName.EnquiryReceived);
    for (let round = 0; round < 8; round += 1) {
      const payload = enquiryPayload();
      const results = await Promise.allSettled(
        Array.from({ length: 8 }, () => recorder.record(entry, delivered(entry, payload))),
      );
      expect(results.filter((result) => result.status === 'rejected')).toEqual([]);
      const [{ n }] = (await query<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM analytics_events WHERE properties ->> 'enquiryId' = $1`,
        [payload.enquiryId],
      )) as [{ n: number }];
      expect(n).toBe(1);
    }
    // One person, one pseudonym, however many of their events raced.
    const [{ subjects }] = (await query<Array<{ subjects: number }>>(
      `SELECT count(*)::int AS subjects FROM analytics_subjects WHERE user_id = $1`,
      [seeker.userId],
    )) as [{ subjects: number }];
    expect(subjects).toBe(1);

    // A payload without what its entry declares is refused whole, and the
    // outbox retries it: nothing is recorded in part.
    const malformed = { ...enquiryPayload(), newLead: 'yes' };
    await expect(recorder.record(entry, delivered(entry, malformed))).rejects.toThrow(/newLead/);
    const withoutIntent: Record<string, unknown> = enquiryPayload();
    delete withoutIntent.intent;
    await expect(recorder.record(entry, delivered(entry, withoutIntent))).rejects.toThrow(/intent/);
    const [{ partial }] = (await query<Array<{ partial: number }>>(
      `SELECT count(*)::int AS partial FROM analytics_events
        WHERE properties ->> 'enquiryId' IN ($1, $2)`,
      [malformed.enquiryId, withoutIntent.enquiryId],
    )) as [{ partial: number }];
    expect(partial).toBe(0);
  });

  /* ============================================================= figures */

  it('shows an organization its own figures, each one metric of one transaction type with its written definition, and withholds what its plan does not show (ANL-007, ANL-008, ANL-014, ADS-022)', async () => {
    await enquire(harness, seeker, world.rentListingId);
    await enquire(harness, seeker, world.saleListingId);
    const accepted = await requestStay(
      harness,
      guest,
      world.listingId,
      localDay(harness, 10),
      localDay(harness, 13),
    );
    await decideRequest(harness, agent, accepted, ReservationDecision.Accept);
    const declined = await requestStay(
      harness,
      guest,
      world.listingId,
      localDay(harness, 20),
      localDay(harness, 22),
    );
    await decideRequest(
      harness,
      agent,
      declined,
      ReservationDecision.Decline,
      'The house is being repainted that week.',
    );
    await harness.deliverOutbox();

    const view = await analytics(agent);
    expect(view).toMatchObject({
      organizationId: world.agency,
      from: MARCH.from,
      until: MARCH.until,
      depth: AnalyticsDepth.Basic,
    });
    expect(valueOf(view, MetricName.ListingsPublished, MetricTransactionType.Catalogue)).toBe(3);
    expect(valueOf(view, MetricName.EnquiriesReceived, MetricTransactionType.LongTermRent)).toBe(1);
    expect(valueOf(view, MetricName.EnquiriesReceived, MetricTransactionType.Sale)).toBe(1);
    expect(valueOf(view, MetricName.EnquiriesReceived, MetricTransactionType.CommercialLease)).toBe(
      0,
    );
    expect(valueOf(view, MetricName.ViewingsConfirmed, MetricTransactionType.LongTermRent)).toBe(0);
    expect(valueOf(view, MetricName.BookingRequestsReceived, MetricTransactionType.ShortStay)).toBe(
      2,
    );
    expect(valueOf(view, MetricName.BookingsAccepted, MetricTransactionType.ShortStay)).toBe(1);
    expect(
      valueOf(view, MetricName.NightsAcceptedByStayDate, MetricTransactionType.ShortStay),
    ).toBe(3);

    // ADS-022: a conversion the plan does not show is withheld by name, with
    // the route to a plan that shows it; never silently left out.
    expect(view.withheld.map((held) => held.metric).sort()).toEqual(
      [MetricName.BookingRequestToAcceptanceConversion, MetricName.LeadToViewingConversion].sort(),
    );
    for (const held of view.withheld) {
      expect(held.reason).toContain('/api/v1/subscription-plans');
    }

    // ANL-007: every figure is of a metric whose definition is served with
    // it, and of a transaction type that metric covers. No money here:
    // revenue is the platform's (ANL-014 as ADR-0010 has it).
    const definitions = new Map(
      view.definitions.map((definition) => [definition.name, definition]),
    );
    expect(definitions.size).toBe(new Set(view.figures.map((figure) => figure.metric)).size);
    for (const figure of view.figures) {
      const definition = definitions.get(figure.metric)!;
      expect(definition.transactionTypes).toContain(figure.transactionType);
      expect(definition.unit).toBe(MetricUnit.Count);
      expect(figure.amount).toBeUndefined();
      expect(figure.stages).toBeUndefined();
      for (const written of [
        definition.title,
        definition.numerator,
        definition.timeBasis,
        definition.periodBoundary,
      ]) {
        expect(written.length).toBeGreaterThan(10);
      }
      expect(definition.filters.length).toBeGreaterThan(0);
    }
    expect(definitions.has(MetricName.PlatformRevenue)).toBe(false);
  });

  it('states each conversion from one named stage to the next, within one transaction type, at the advanced depth (ANL-008, ADS-022)', async () => {
    await entitled(harness, world.agent, world.agency, EVERYTHING);
    // A lead about the rent, with a viewing confirmed; a lead about the sale, without.
    await confirmedViewing(harness, world);
    await enquire(harness, seeker, world.saleListingId);
    const accepted = await requestStay(
      harness,
      guest,
      world.listingId,
      localDay(harness, 10),
      localDay(harness, 13),
    );
    await decideRequest(harness, agent, accepted, ReservationDecision.Accept);
    // Asked for, and not yet answered.
    await requestStay(
      harness,
      guest,
      world.listingId,
      localDay(harness, 20),
      localDay(harness, 22),
    );
    await harness.deliverOutbox();

    const view = await analytics(agent);
    expect(view.depth).toBe(AnalyticsDepth.Advanced);
    expect(view.withheld).toEqual([]);
    expect(valueOf(view, MetricName.ViewingsConfirmed, MetricTransactionType.LongTermRent)).toBe(1);
    expect(
      figureOf(view, MetricName.LeadToViewingConversion, MetricTransactionType.LongTermRent),
    ).toMatchObject({ value: 1, stages: { from: 1, to: 1 } });
    expect(
      figureOf(view, MetricName.LeadToViewingConversion, MetricTransactionType.Sale),
    ).toMatchObject({ value: 0, stages: { from: 1, to: 0 } });
    // A share of nothing is no share, never a division by zero.
    expect(
      figureOf(view, MetricName.LeadToViewingConversion, MetricTransactionType.CommercialLease),
    ).toMatchObject({ value: null, stages: { from: 0, to: 0 } });
    expect(
      figureOf(
        view,
        MetricName.BookingRequestToAcceptanceConversion,
        MetricTransactionType.ShortStay,
      ),
    ).toMatchObject({ value: 0.5, stages: { from: 2, to: 1 } });

    // ANL-008: every figure is one stage, or one named stage to the next, of
    // one transaction type. A conversion names both stages, and none spans
    // lead, viewing, booking and payment.
    for (const definition of view.definitions) {
      if (definition.unit === MetricUnit.Ratio) {
        expect(definition.denominator).not.toBeNull();
        const longTerm = definition.transactionTypes.every((type) =>
          (
            [
              MetricTransactionType.Sale,
              MetricTransactionType.LongTermRent,
              MetricTransactionType.CommercialLease,
            ] as MetricTransactionType[]
          ).includes(type),
        );
        const shortStay = definition.transactionTypes.every(
          (type) => type === MetricTransactionType.ShortStay,
        );
        expect(longTerm !== shortStay).toBe(true);
      } else {
        expect(definition.denominator).toBeNull();
      }
    }
    expect(new Set(view.figures.map((figure) => figure.metric))).toEqual(
      new Set(Object.values(MetricName).filter((name) => name !== MetricName.PlatformRevenue)),
    );
  });

  it('counts nights on the property’s local stay dates, split at the period boundary, and marks a figure provisional within its settling time (ANL-012, ANL-013)', async () => {
    // Arrives on 30 March and leaves on 2 April: two nights in March, one in April.
    const record = await requestStay(harness, guest, world.listingId, '2027-03-30', '2027-04-02');
    await decideRequest(harness, agent, record, ReservationDecision.Accept);
    await harness.deliverOutbox();
    const march = await analytics(agent);
    expect(
      valueOf(march, MetricName.NightsAcceptedByStayDate, MetricTransactionType.ShortStay),
    ).toBe(2);
    const april = await analytics(agent, world.agency, { from: '2027-04-01', until: '2027-05-01' });
    expect(
      valueOf(april, MetricName.NightsAcceptedByStayDate, MetricTransactionType.ShortStay),
    ).toBe(1);
    // Accepted in March: the acceptance counts in March, its nights where they fall.
    expect(valueOf(april, MetricName.BookingsAccepted, MetricTransactionType.ShortStay)).toBe(0);
    const nights = march.definitions.find(
      (definition) => definition.name === MetricName.NightsAcceptedByStayDate,
    )!;
    expect(nights.timeZone).toBe(MetricTimeZone.PropertyLocal);
    for (const definition of march.definitions) {
      if (definition.name !== MetricName.NightsAcceptedByStayDate) {
        expect(definition.timeZone).toBe(MetricTimeZone.Utc);
      }
    }

    // ANL-013: February ended at midnight, nine hours ago. Its figures may
    // still move until each metric's settling time has passed.
    const february: AnalyticsPeriod = { from: '2027-02-01', until: '2027-03-01' };
    const early = await analytics(agent, world.agency, february);
    expect(early.figures.length).toBeGreaterThan(0);
    expect(early.figures.every((figure) => figure.provisional)).toBe(true);
    for (const definition of early.definitions) {
      expect(definition.settlingHours).toBe(24);
    }
    harness.clock.advanceMs(DAY_MS);
    const settled = await analytics(agent, world.agency, february);
    expect(settled.figures.every((figure) => !figure.provisional)).toBe(true);
    // March has not ended: every figure of it is provisional.
    expect((await analytics(agent)).figures.every((figure) => figure.provisional)).toBe(true);
  });

  it('refuses a period that is not one, or is longer than a year (ANL-012)', async () => {
    for (const [period, rule] of [
      [{ from: '2027-03-01', until: '2027-03-01' }, 'afterFrom'],
      [{ from: '2027-03-02', until: '2027-03-01' }, 'afterFrom'],
      [{ from: '2026-01-01', until: '2027-01-03' }, 'maxPeriod'],
    ] as const) {
      await expect(analytics(agent, world.agency, period)).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
        details: [expect.objectContaining({ field: 'until', rule })],
      });
    }
  });

  /* ============================================================= tenancy */

  it('never shows one organization another’s figures, and shows an organization’s to its administrators alone (ANL-015, ANL-019)', async () => {
    // A listing of the owner's organization, published: its event is the owner's alone.
    await harness.moduleRef.get(AnalyticsRecorder).record(
      entryOf(AnalyticsEventName.ListingPublished),
      delivered(entryOf(AnalyticsEventName.ListingPublished), {
        listingId: randomUUID(),
        organizationId: world.ownerOrganization,
        propertyId: world.propertyId,
        status: 'published',
        at: harness.clock.now().toISOString(),
      }),
    );
    const owner = await world.owner.subject();
    expect(
      valueOf(
        await analytics(owner, world.ownerOrganization),
        MetricName.ListingsPublished,
        MetricTransactionType.Catalogue,
      ),
    ).toBe(1);
    expect(
      valueOf(
        await analytics(agent),
        MetricName.ListingsPublished,
        MetricTransactionType.Catalogue,
      ),
    ).toBe(3);

    // Not a member: the organization is not there to be seen. Platform
    // staff are not its members either.
    await expect(analytics(owner, world.agency)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    const administrator = await (
      await staffPerson(harness, 'admin@platform.test', [PlatformRole.Administrator])
    ).subject();
    await expect(analytics(administrator, world.agency)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    // Someone who administers both sees each organization's figures apart,
    // never the two together.
    const both = await person(harness, 'both@public.test');
    await addMember(harness, world.agent, world.agency, both, OrganizationRole.Administrator);
    await addMember(
      harness,
      world.owner,
      world.ownerOrganization,
      both,
      OrganizationRole.Administrator,
    );
    const bothSubject = await both.subject();
    for (const [organizationId, published] of [
      [world.agency, 3],
      [world.ownerOrganization, 1],
    ] as const) {
      expect(
        valueOf(
          await analytics(bothSubject, organizationId),
          MetricName.ListingsPublished,
          MetricTransactionType.Catalogue,
        ),
      ).toBe(published);
    }
    // A member who is not an administrator is refused (ANL-015's agent view is not built).
    const colleague = await person(harness, 'colleague@agency.test');
    await addMember(harness, world.agent, world.agency, colleague, OrganizationRole.Agent);
    await expect(analytics(await colleague.subject(), world.agency)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
  });

  /* ============================================================= revenue */

  it('reports the platform’s revenue from the ledger, per currency and kind, net of reversals, and never summed across currencies (ANL-009, ANL-010)', async () => {
    await entitled(harness, world.agent, world.agency, EVERYTHING);
    const [invoice] = await query<Array<{ total: string; currency: string }>>(
      `SELECT total_amount_minor::text AS total, currency FROM subscription_invoices`,
    );
    const ledger = harness.moduleRef.get(Ledger);
    // Listing fees paid in another currency, as under an earlier billing
    // currency: one kept, one reversed by a lost dispute, one in February;
    // and one in the billing currency, which is never added to them.
    const feePaid = (amountMinor: number, effectiveAt: Date, currency = 'USD') =>
      harness.dataSource.transaction((manager) =>
        ledger.post(manager, {
          kind: LedgerPostingKind.ListingFeePaid,
          currency,
          idempotencyKey: `analytics-spec:${randomUUID()}`,
          source: { type: 'listing_fee_invoice', id: randomUUID() },
          reason: `A listing fee paid in ${currency}.`,
          effectiveAt,
          lines: [
            debit(platformAccount(LedgerAccountType.ProviderClearing), amountMinor),
            credit(platformAccount(LedgerAccountType.PlatformRevenue), amountMinor),
          ],
        }),
      );
    await feePaid(30_00, harness.clock.now());
    const chargedBack = await feePaid(12_00, harness.clock.now());
    await harness.dataSource.transaction((manager) =>
      ledger.reverse(manager, chargedBack.postingId, 'The payer won a dispute.', null),
    );
    await feePaid(99_00, new Date(Date.parse(`${MARCH.from}T00:00:00.000Z`) - 1));
    await feePaid(7_00, harness.clock.now(), 'GHS');

    const finance = await (
      await staffPerson(harness, 'finance@platform.test', [PlatformRole.FinanceOperator])
    ).subject();
    const revenue = harness.moduleRef.get(GetPlatformRevenueUseCase);
    const view = await revenue.execute(finance, MARCH);
    expect(view.figures).toEqual([
      {
        metric: MetricName.PlatformRevenue,
        transactionType: MetricTransactionType.ListingFee,
        value: null,
        amount: { amountMinor: 7_00, currency: 'GHS' },
        provisional: true,
      },
      {
        metric: MetricName.PlatformRevenue,
        transactionType: MetricTransactionType.Subscription,
        value: null,
        amount: { amountMinor: Number(invoice!.total), currency: invoice!.currency },
        provisional: true,
      },
      {
        metric: MetricName.PlatformRevenue,
        transactionType: MetricTransactionType.ListingFee,
        value: null,
        amount: { amountMinor: 30_00, currency: 'USD' },
        provisional: true,
      },
    ]);
    expect(invoice!.currency).toBe('GHS');
    expect(view.definitions.map((definition) => definition.unit)).toEqual([MetricUnit.Money]);
    const february = await revenue.execute(finance, { from: '2027-02-01', until: '2027-03-01' });
    expect(february.figures).toEqual([
      expect.objectContaining({ amount: { amountMinor: 99_00, currency: 'USD' } }),
    ]);

    // A platform administrator may read it; an organization's administrator may not.
    const administrator = await (
      await staffPerson(harness, 'admin@platform.test', [PlatformRole.Administrator])
    ).subject();
    expect((await revenue.execute(administrator, MARCH)).figures).toHaveLength(3);
    await expect(revenue.execute(agent, MARCH)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
  });
});
