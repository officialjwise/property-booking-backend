# Analytics event taxonomy

Requirements: ANL-001 to ANL-006. The code's copy is
`apps/api/src/modules/analytics/domain/analytics-taxonomy.ts`, and the database refuses
any name and version not in it. `analytics-taxonomy.spec.ts` fails if this table, the code
or the database's list disagree.

## The rules

- **Closed.** No analytics event exists that is not a row below. There is no client-side
  event collection and no third-party processor (ANL-024).
- **Derived from the outbox.** Each event is built when its trigger, a domain event
  written in the same transaction as the change, is delivered. A change that rolled back
  wrote no trigger, so analytics never records something the database did not commit
  (ANL-002).
- **Its envelope** (ANL-003): an id; the instant the fact happened; the schema version;
  the correlation id of the request that caused it; the subject. A person is stored as a
  random pseudonym, which only `analytics_subjects` links to an account. An organization
  is named by its id, because it is not a person. A job is `system`.
- **Its properties are the ones listed, and nothing else** (ANL-004). Each is read from
  its trigger's payload by name and checked against its type. No event carries a
  credential, a payment identifier, verification evidence, a coordinate, a message body,
  free text or a contact detail. Money is never an event property: revenue is read from
  the ledger.
- **Versioned** (ANL-005). A breaking change adds a new version beside the old one.
- **Idempotent** (ANL-006). An event's id is derived from its name, version and the fact
  it records: the enquiry, the viewing, the booking, or for a publication the outbox
  event. A trigger delivered twice, or once per recipient, records one event.

## The events

| Event                 | Version | Trigger                 | Owner           | Subject      | Properties                                                                               |
| --------------------- | ------- | ----------------------- | --------------- | ------------ | ---------------------------------------------------------------------------------------- |
| `listing_published`   | 1       | `listing.published`     | listings module | organization | `listingId`: uuid                                                                        |
| `listing_unpublished` | 1       | `listing.unpublished`   | listings module | organization | `listingId`: uuid, `status`: enum                                                        |
| `enquiry_received`    | 1       | `lead.enquiry_received` | leads module    | user         | `enquiryId`: uuid, `leadId`: uuid, `listingId`: uuid, `intent`: enum, `newLead`: boolean |
| `viewing_confirmed`   | 1       | `viewing.confirmed`     | viewings module | user         | `viewingId`: uuid, `leadId`: uuid, `listingId`: uuid, `intent`: enum                     |
| `booking_requested`   | 1       | `booking.requested`     | bookings module | user         | `bookingId`: uuid, `listingId`: uuid, `arrival`: date, `departure`: date                 |
| `booking_accepted`    | 1       | `booking.accepted`      | bookings module | organization | `bookingId`: uuid, `listingId`: uuid, `arrival`: date, `departure`: date                 |
| `booking_declined`    | 1       | `booking.declined`      | bookings module | organization | `bookingId`: uuid, `listingId`: uuid, `arrival`: date, `departure`: date                 |
| `booking_expired`     | 1       | `booking.expired`       | bookings module | system       | `bookingId`: uuid, `listingId`: uuid, `arrival`: date, `departure`: date                 |

What each records:

- `listing_published`: a listing passed the publish gate and became public. Every
  publication is its own event.
- `listing_unpublished`: a published listing stopped being public. `status` says how:
  withdrawn, expired, suspended or taken down.
- `enquiry_received`: a seeker sent an enquiry about a listing for sale, long-term rent or
  commercial lease. `newLead` is true when it opened a lead. The subject is the seeker.
- `viewing_confirmed`: both sides agreed a viewing's time. A viewing confirmed again after
  a new time is the same event. `intent` is the lead's. The subject is whoever confirmed.
- `booking_requested`: a guest asked for a free reservation. The subject is the guest.
  The dates are the property's local calendar dates.
- `booking_accepted` and `booking_declined`: the listing organization answered the
  request.
- `booking_expired`: nobody answered in time, and the request ended.

Payments are not events. A paid listing-fee or subscription invoice reaches the figures
through the ledger, which also reflects a chargeback (ANL-010).
