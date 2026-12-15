import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AnalyticsEventName } from '@officialjwise/property-booking-contracts';
import {
  TAXONOMY,
  TaxonomyPayloadError,
  derive,
  eventId,
  type TaxonomyEntry,
} from './analytics-taxonomy';

const ROOT = resolve(__dirname, '../../../../../..');

/** What no analytics event may carry (ANL-004), as payloads have spelled it. */
const FORBIDDEN = {
  email: 'seeker@example.test',
  phone: '+233200000000',
  message: 'Is it still available? Call me on 0200000000',
  body: 'a message body',
  latitude: 5.6037,
  longitude: -0.187,
  password: 'hunter2',
  token: 'tok_live',
  secret: 'shh',
  providerReference: 'pi_3Nx',
  accountHolder: 'Ama Mensah',
  accountEnding: '4821',
  storageKey: 'evidence/abc',
  respondBy: '2027-05-04T09:00:00.000Z',
  reference: 'PMTP-ABC123',
  reason: 'a free-text reason',
};

/** A payload with every field any entry reads, valid, and the forbidden ones beside them. */
function payloadFor(entry: TaxonomyEntry): Record<string, unknown> {
  const payload: Record<string, unknown> = { ...FORBIDDEN, organizationId: randomUUID() };
  payload[entry.occurredAt] = '2027-05-03T09:00:00.000Z';
  if (entry.identity) payload[entry.identity] = randomUUID();
  if (entry.subject.kind === 'user') payload[entry.subject.from] = randomUUID();
  for (const spec of Object.values(entry.properties)) {
    payload[spec.from] =
      spec.type === 'uuid'
        ? (payload[spec.from] ?? randomUUID())
        : spec.type === 'boolean'
          ? true
          : spec.type === 'date'
            ? spec.from === 'departure'
              ? '2027-06-04'
              : '2027-06-01'
            : spec.values![0];
  }
  return payload;
}

describe('the taxonomy is closed and documented (ANL-001, ANL-005)', () => {
  it('has an entry for every event name, each version once, and no domain event feeding two names', () => {
    expect([...new Set(TAXONOMY.map((entry) => entry.name))].sort()).toEqual(
      Object.values(AnalyticsEventName).sort(),
    );
    expect(new Set(TAXONOMY.map((entry) => `${entry.name}:${entry.version}`)).size).toBe(
      TAXONOMY.length,
    );
    // Two versions of one event may share a trigger while both are recorded (ANL-005).
    const namesByTrigger = new Map<string, Set<string>>();
    for (const entry of TAXONOMY) {
      namesByTrigger.set(
        entry.trigger,
        (namesByTrigger.get(entry.trigger) ?? new Set()).add(entry.name),
      );
    }
    expect([...namesByTrigger.values()].every((names) => names.size === 1)).toBe(true);
  });

  it('lets the database accept exactly these names and versions', () => {
    const migration = readFileSync(
      resolve(
        ROOT,
        'apps/api/src/infrastructure/database/migrations/1797400000000-ReferralsAndAnalytics.ts',
      ),
      'utf8',
    );
    const list = /const TAXONOMY = `([^`]*)`/.exec(migration)![1]!;
    const inDatabase = [...list.matchAll(/'([a-z_]+:\d+)'/g)].map((match) => match[1]).sort();
    expect(inDatabase).toEqual(TAXONOMY.map((entry) => `${entry.name}:${entry.version}`).sort());
  });

  it('is documented entry by entry, with its trigger, owner, subject and every property and type', () => {
    const doc = readFileSync(resolve(ROOT, 'docs/analytics/event-taxonomy.md'), 'utf8');
    const rows = doc
      .split('\n')
      .filter((line) => /^\| `[a-z_]+` /.test(line))
      .map((line) => line.split('|').map((cell) => cell.trim()));
    const documented = rows.map((cells) => ({
      name: cells[1]!.replace(/`/g, ''),
      version: Number(cells[2]),
      trigger: cells[3]!.replace(/`/g, ''),
      owner: cells[4]!,
      subject: cells[5]!,
      properties: cells[6]!,
    }));
    expect(documented).toEqual(
      TAXONOMY.map((entry) => ({
        name: entry.name,
        version: entry.version,
        trigger: entry.trigger,
        owner: entry.owner,
        subject: entry.subject.kind,
        properties: Object.entries(entry.properties)
          .map(([name, spec]) => `\`${name}\`: ${spec.type}`)
          .join(', '),
      })),
    );
  });
});

/**
 * What a consumer of an event relies on: who its subject is, and each
 * property's name, type and values. Where a property is read from, the
 * owner and the prose are not the schema.
 */
function schemaDigest(entry: TaxonomyEntry): string {
  const properties = Object.keys(entry.properties)
    .sort()
    .map((name) => {
      const spec = entry.properties[name]!;
      return [name, spec.type, [...(spec.values ?? [])].sort()];
    });
  return createHash('sha256')
    .update(JSON.stringify({ subject: entry.subject.kind, properties }))
    .digest('hex')
    .slice(0, 16);
}

/**
 * Every released schema, pinned (ANL-005). Editing a released entry changes
 * its digest and fails here: add the changed schema as a new version beside
 * it, with a pin of its own, and record both until the old one is retired.
 * A pin is never edited. A new enum value is a change a consumer feels, so
 * it is a new version too.
 */
const RELEASED: Readonly<Record<string, string>> = {
  'booking_accepted:1': 'e82d8a4917ebc9da',
  'booking_declined:1': 'e82d8a4917ebc9da',
  'booking_expired:1': 'e15197c9bcfbefe9',
  'booking_requested:1': 'dd33163871b8a069',
  'enquiry_received:1': '65a88472cf664810',
  'listing_published:1': 'a8d1b9010dc0097b',
  'listing_unpublished:1': '5dc6feb2e7ac4c33',
  'viewing_confirmed:1': 'efa54e1fb2cf153a',
};

describe('a released schema never changes: a breaking change is a new version (ANL-005)', () => {
  it('pins every entry, and every pin still matches its entry', () => {
    expect(
      Object.fromEntries(
        TAXONOMY.map((entry) => [`${entry.name}:${entry.version}`, schemaDigest(entry)]),
      ),
    ).toEqual(RELEASED);
  });

  it('changes the digest for every change a consumer would feel, and for nothing else', () => {
    const entry = TAXONOMY.find((each) =>
      Object.values(each.properties).some((spec) => spec.type === 'enum'),
    )!;
    const [name, spec] = Object.entries(entry.properties).find(([, each]) => each.type === 'enum')!;
    const { [name]: _removed, ...without } = entry.properties;
    const pinned = schemaDigest(entry);
    for (const changed of [
      { ...entry, subject: { kind: 'system' } as const },
      { ...entry, properties: { ...entry.properties, added: { type: 'boolean', from: 'added' } } },
      { ...entry, properties: without },
      { ...entry, properties: { ...without, renamed: spec } },
      { ...entry, properties: { ...entry.properties, [name]: { ...spec, type: 'uuid' } } },
      {
        ...entry,
        properties: { ...entry.properties, [name]: { ...spec, values: [...spec.values!, 'new'] } },
      },
      {
        ...entry,
        properties: { ...entry.properties, [name]: { ...spec, values: spec.values!.slice(1) } },
      },
    ] satisfies TaxonomyEntry[]) {
      expect(schemaDigest(changed)).not.toBe(pinned);
    }
    expect(
      schemaDigest({
        ...entry,
        owner: 'another module',
        description: 'Reworded.',
        properties: { ...entry.properties, [name]: { ...spec, from: 'elsewhere' } },
      }),
    ).toBe(pinned);
  });
});

describe('an event carries its declared properties and nothing else (ANL-003, ANL-004)', () => {
  it.each(TAXONOMY.map((entry) => [entry.name, entry] as const))(
    '%s takes only what it declares, however much the payload carries',
    (_name, entry) => {
      const source = { id: randomUUID(), payload: payloadFor(entry) };
      const event = derive(entry, source);
      expect(Object.keys(event.properties).sort()).toEqual(Object.keys(entry.properties).sort());
      const serialised = JSON.stringify(event);
      for (const value of Object.values(FORBIDDEN)) {
        expect(serialised).not.toContain(String(value));
      }
      expect(event.occurredAt.toISOString()).toBe('2027-05-03T09:00:00.000Z');
      expect(event.organizationId).toBe(source.payload.organizationId);
      expect(event.subject.kind).toBe(entry.subject.kind);
    },
  );

  it('declares no property whose name is a kind of personal or payment data', () => {
    const names = TAXONOMY.flatMap((entry) => Object.keys(entry.properties));
    for (const name of names) {
      expect(name).not.toMatch(
        /email|phone|message|body|name|address|lat|lng|lon|password|token|secret|provider|account|evidence|storage|note|reason|reference|amount|price/i,
      );
    }
  });

  it('refuses a payload that lacks a declared property, rather than record half an event', () => {
    const entry = TAXONOMY.find((e) => e.name === AnalyticsEventName.EnquiryReceived)!;
    for (const field of ['enquiryId', 'leadId', 'intent', 'newLead', 'organizationId', 'at']) {
      const payload = payloadFor(entry);
      delete payload[field];
      expect(() => derive(entry, { id: randomUUID(), payload })).toThrow(TaxonomyPayloadError);
    }
    const shortStay = { ...payloadFor(entry), intent: 'short_stay' };
    expect(() => derive(entry, { id: randomUUID(), payload: shortStay })).toThrow(
      TaxonomyPayloadError,
    );
  });
});

describe('the same fact is one event, however often it is delivered (ANL-006)', () => {
  it('derives the same id from two deliveries of one fact', () => {
    const entry = TAXONOMY.find((e) => e.name === AnalyticsEventName.BookingRequested)!;
    const payload = payloadFor(entry);
    // One delivery per front-desk member: different outbox events, one request.
    const first = derive(entry, { id: randomUUID(), payload });
    const second = derive(entry, { id: randomUUID(), payload });
    expect(first.id).toBe(second.id);
    expect(first.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('keeps each publication its own fact, by the outbox event’s id', () => {
    const entry = TAXONOMY.find((e) => e.name === AnalyticsEventName.ListingPublished)!;
    const payload = payloadFor(entry);
    const one = randomUUID();
    expect(derive(entry, { id: one, payload }).id).toBe(derive(entry, { id: one, payload }).id);
    expect(derive(entry, { id: one, payload }).id).not.toBe(
      derive(entry, { id: randomUUID(), payload }).id,
    );
  });

  it('never gives two entries the same id for one fact', () => {
    const fact = randomUUID();
    const ids = TAXONOMY.map((entry) => eventId(entry, fact));
    expect(new Set(ids).size).toBe(ids.length);
  });
});
