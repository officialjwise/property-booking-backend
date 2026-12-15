import { createHash } from 'node:crypto';
import {
  AnalyticsEventName,
  ListingIntent,
  ListingStatus,
} from '@officialjwise/property-booking-contracts';

/**
 * The closed analytics taxonomy (ANL-001, ANL-005).
 *
 * Each entry names the event, its version, the domain event it is derived
 * from, who owns it, its subject and every property with its type. An
 * analytics event is built only here, from its trigger's payload, one
 * declared property at a time: a field the entry does not declare cannot
 * reach the event, whatever the payload carries (ANL-004). The database
 * refuses any name and version not listed here, and
 * `docs/analytics/event-taxonomy.md` documents the same entries; a test
 * holds all three together.
 *
 * A breaking change to an entry is a new version beside the old one, never
 * an edit to it (ANL-005).
 */

export type PropertyType = 'uuid' | 'boolean' | 'date' | 'enum';

export interface PropertySpec {
  readonly type: PropertyType;
  /** The payload field it is read from. */
  readonly from: string;
  /** For an enum, every value it may hold. */
  readonly values?: readonly string[];
}

export type SubjectRule =
  /** The person who acted, by the payload field holding their user id: pseudonymised. */
  | { readonly kind: 'user'; readonly from: string }
  /** The organization the event is about: not a person, so not pseudonymised. */
  | { readonly kind: 'organization' }
  /** Nobody acted: a job did. */
  | { readonly kind: 'system' };

export interface TaxonomyEntry {
  readonly name: AnalyticsEventName;
  readonly version: number;
  /** The outbox event type it is derived from (ANL-002). */
  readonly trigger: string;
  /** The module that owns the trigger and answers for the event. */
  readonly owner: string;
  readonly description: string;
  /**
   * The payload field naming the fact the event records, so the same fact
   * delivered twice is one event (ANL-006). Null: each delivery of the
   * trigger is its own fact, identified by the outbox event's id.
   */
  readonly identity: string | null;
  /** The payload field holding the instant the fact happened. */
  readonly occurredAt: string;
  readonly subject: SubjectRule;
  readonly properties: Readonly<Record<string, PropertySpec>>;
}

const LONG_TERM_INTENTS: readonly string[] = [
  ListingIntent.Sale,
  ListingIntent.LongTermRent,
  ListingIntent.CommercialLease,
];
const UNPUBLISHED_STATUSES: readonly string[] = Object.values(ListingStatus).filter(
  (status) => status !== ListingStatus.Published,
);

const listingId: PropertySpec = { type: 'uuid', from: 'listingId' };
const bookingProperties: Readonly<Record<string, PropertySpec>> = {
  bookingId: { type: 'uuid', from: 'bookingId' },
  listingId,
  arrival: { type: 'date', from: 'arrival' },
  departure: { type: 'date', from: 'departure' },
};

export const TAXONOMY: readonly TaxonomyEntry[] = [
  {
    name: AnalyticsEventName.ListingPublished,
    version: 1,
    trigger: 'listing.published',
    owner: 'listings module',
    description: 'A listing passed the publish gate and became public.',
    identity: null,
    occurredAt: 'at',
    subject: { kind: 'organization' },
    properties: { listingId },
  },
  {
    name: AnalyticsEventName.ListingUnpublished,
    version: 1,
    trigger: 'listing.unpublished',
    owner: 'listings module',
    description: 'A published listing stopped being public, and why.',
    identity: null,
    occurredAt: 'at',
    subject: { kind: 'organization' },
    properties: {
      listingId,
      status: { type: 'enum', from: 'status', values: UNPUBLISHED_STATUSES },
    },
  },
  {
    name: AnalyticsEventName.EnquiryReceived,
    version: 1,
    trigger: 'lead.enquiry_received',
    owner: 'leads module',
    description:
      'A seeker sent an enquiry about a listing for sale or long-term rent. `newLead` is true when it opened a lead.',
    identity: 'enquiryId',
    occurredAt: 'at',
    subject: { kind: 'user', from: 'seekerUserId' },
    properties: {
      enquiryId: { type: 'uuid', from: 'enquiryId' },
      leadId: { type: 'uuid', from: 'leadId' },
      listingId,
      intent: { type: 'enum', from: 'intent', values: LONG_TERM_INTENTS },
      newLead: { type: 'boolean', from: 'newLead' },
    },
  },
  {
    name: AnalyticsEventName.ViewingConfirmed,
    version: 1,
    trigger: 'viewing.confirmed',
    owner: 'viewings module',
    description:
      'Both sides agreed a viewing’s time. A viewing confirmed again after a new time counts once.',
    identity: 'viewingId',
    occurredAt: 'at',
    // The seeker whose viewing it is, whichever side agreed the time last.
    subject: { kind: 'user', from: 'seekerUserId' },
    properties: {
      viewingId: { type: 'uuid', from: 'viewingId' },
      leadId: { type: 'uuid', from: 'leadId' },
      listingId,
      intent: { type: 'enum', from: 'intent', values: LONG_TERM_INTENTS },
    },
  },
  {
    name: AnalyticsEventName.BookingRequested,
    version: 1,
    trigger: 'booking.requested',
    owner: 'bookings module',
    description: 'A guest asked for a short stay: a free reservation awaiting the host’s answer.',
    identity: 'bookingId',
    occurredAt: 'at',
    subject: { kind: 'user', from: 'guestUserId' },
    properties: bookingProperties,
  },
  {
    name: AnalyticsEventName.BookingAccepted,
    version: 1,
    trigger: 'booking.accepted',
    owner: 'bookings module',
    description: 'The listing organization accepted a requested stay.',
    identity: 'bookingId',
    occurredAt: 'at',
    subject: { kind: 'organization' },
    properties: bookingProperties,
  },
  {
    name: AnalyticsEventName.BookingDeclined,
    version: 1,
    trigger: 'booking.declined',
    owner: 'bookings module',
    description: 'The listing organization declined a requested stay.',
    identity: 'bookingId',
    occurredAt: 'at',
    subject: { kind: 'organization' },
    properties: bookingProperties,
  },
  {
    name: AnalyticsEventName.BookingExpired,
    version: 1,
    trigger: 'booking.expired',
    owner: 'bookings module',
    description: 'Nobody answered a requested stay in time, so it ended.',
    identity: 'bookingId',
    occurredAt: 'at',
    subject: { kind: 'system' },
    properties: bookingProperties,
  },
];

/** What the recorder writes for one delivered domain event. */
export interface DerivedEvent {
  readonly id: string;
  readonly name: AnalyticsEventName;
  readonly version: number;
  readonly occurredAt: Date;
  readonly organizationId: string;
  readonly subject:
    | { readonly kind: 'user'; readonly userId: string }
    | { readonly kind: 'organization' }
    | { readonly kind: 'system' };
  readonly properties: Readonly<Record<string, string | boolean>>;
}

/** A trigger's payload that does not have what its entry declares. Never recorded half. */
export class TaxonomyPayloadError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Builds the analytics event a delivered domain event stands for, from
 * the declared properties alone. The event's id is derived from its name,
 * version and the fact it records, so delivering the trigger again, or
 * once per recipient, records nothing new (ANL-006).
 */
export function derive(
  entry: TaxonomyEntry,
  source: { readonly id: string; readonly payload: Record<string, unknown> },
): DerivedEvent {
  const { payload } = source;
  const organizationId = uuidOf(payload, 'organizationId', entry);
  const occurredAt = new Date(stringOf(payload, entry.occurredAt, entry));
  if (Number.isNaN(occurredAt.getTime())) {
    throw new TaxonomyPayloadError(`${entry.name}: "${entry.occurredAt}" is not an instant`);
  }
  const properties: Record<string, string | boolean> = {};
  for (const [name, spec] of Object.entries(entry.properties)) {
    properties[name] = valueOf(payload, spec, entry);
  }
  const fact =
    entry.identity === null ? `outbox:${source.id}` : uuidOf(payload, entry.identity, entry);
  return {
    id: eventId(entry, fact),
    name: entry.name,
    version: entry.version,
    occurredAt,
    organizationId,
    subject:
      entry.subject.kind === 'user'
        ? { kind: 'user', userId: uuidOf(payload, entry.subject.from, entry) }
        : { kind: entry.subject.kind },
    properties,
  };
}

/** A UUID derived from the entry and the fact, in the RFC 4122 layout (version 8). */
export function eventId(entry: Pick<TaxonomyEntry, 'name' | 'version'>, fact: string): string {
  const hex = createHash('sha256')
    .update(`pmtp-analytics\n${entry.name}\n${entry.version}\n${fact}`, 'utf8')
    .digest('hex');
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function valueOf(
  payload: Record<string, unknown>,
  spec: PropertySpec,
  entry: TaxonomyEntry,
): string | boolean {
  switch (spec.type) {
    case 'uuid':
      return uuidOf(payload, spec.from, entry);
    case 'boolean': {
      const value = payload[spec.from];
      if (typeof value !== 'boolean') {
        throw new TaxonomyPayloadError(`${entry.name}: "${spec.from}" is not a boolean`);
      }
      return value;
    }
    case 'date': {
      const value = stringOf(payload, spec.from, entry);
      if (!DATE.test(value)) {
        throw new TaxonomyPayloadError(`${entry.name}: "${spec.from}" is not a calendar date`);
      }
      return value;
    }
    case 'enum': {
      const value = stringOf(payload, spec.from, entry);
      if (!(spec.values ?? []).includes(value)) {
        throw new TaxonomyPayloadError(`${entry.name}: "${spec.from}" is not one of its values`);
      }
      return value;
    }
  }
}

function stringOf(payload: Record<string, unknown>, field: string, entry: TaxonomyEntry): string {
  const value = payload[field];
  if (typeof value !== 'string' || value.length === 0) {
    throw new TaxonomyPayloadError(`${entry.name}: "${field}" is missing`);
  }
  return value;
}

function uuidOf(payload: Record<string, unknown>, field: string, entry: TaxonomyEntry): string {
  const value = stringOf(payload, field, entry);
  if (!UUID.test(value)) {
    throw new TaxonomyPayloadError(`${entry.name}: "${field}" is not a UUID`);
  }
  return value.toLowerCase();
}
