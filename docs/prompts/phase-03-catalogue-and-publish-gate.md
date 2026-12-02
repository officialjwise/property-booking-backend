# Phase 3: Properties, units, listings and the publish gate

> Paste into Claude Code at the repository root. Phases 1 and 2 must be complete, with
> the INV-D evidence from Phase 2 green.

## Context

Three records, three jobs, and keeping them apart is the point:

- **Property** is the physical fact at an address. It changes rarely.
- **Unit** is what inventory and occupancy attach to. A single dwelling is a property
  with exactly one unit, so inventory logic has no special case.
- **Listing** is a commercial advertisement with its own lifecycle. One property can
  carry several listings over time, or at once with different intents.

The publish gate is the most important control in this phase and closes most of INV-D.

## Requirements to satisfy

**PROP-001 to PROP-037** in full.

| Area              | IDs                  |
| ----------------- | -------------------- |
| Property and unit | PROP-001 to PROP-009 |
| Listings          | PROP-010 to PROP-019 |
| The publish gate  | PROP-020 to PROP-024 |
| Media             | PROP-025 to PROP-033 |
| Address privacy   | PROP-034 to PROP-037 |

## Build

### 1. Property and unit (`src/modules/properties`)

**Check whether `properties` already exists before writing the migration.** Phase 2 needs
property identity to hang a mandate on: ORG-020 forbids a second active exclusive mandate
for the same property and intent, and that has to be a database constraint, which needs a
real column and a real foreign key rather than a loose uuid. So Phase 2 may have created a
minimal `properties` table carrying identity and ownership only.

If it exists, **extend it, do not recreate it.** Migrations are forward-only, so a second
`CREATE TABLE` is not an option and neither is editing Phase 2's migration. Add the
columns below with `ALTER TABLE` in a new migration, and add the constraints and indexes
that the fuller model needs.

What Phase 2 is not allowed to have modelled, and what therefore belongs here whatever it
did: address, coordinates, time zone, property type, tenure, units, capacity, media,
publication state. If you find any of those already present, stop and report it rather
than working around it, because it means the two phases disagree about who owns the model
and that is worth a human deciding.

- Property: type, structured address, coordinates, country, administrative area, **IANA
  time zone**, creating organization (PROP-001).
- Store the national addressing identifier where the market uses one, such as Ghana's
  digital address code (PROP-003).
- **Coordinates are canonical `numeric(9,6)` latitude and longitude.** Maintain the
  PostGIS geography column and its GIST index only where the extension exists. See
  ADR-0005 (PROP-004).
- Unit: reference, type, bedroom and bathroom counts, floor area with its unit, floor
  level, maximum occupancy, and **an explicit integer capacity where identical units are
  pooled** (PROP-006, PROP-007). The booking phase depends on that capacity being a real
  column, not an inference.
- Land supports parcel size, boundary description, tenure and a title reference that is
  **never displayed publicly** (PROP-008).
- Nothing that has carried a published listing, an enquiry, a viewing or a booking is
  hard-deleted. Archive (PROP-009).

### 2. Listings (`src/modules/listings`)

- Exactly one intent per listing: sale, long-term rent, commercial lease, short stay
  (PROP-010).
- Price basis is explicit and always shown beside the figure (PROP-012). A total sale
  price and a nightly rate are not comparable numbers and the model must not let them be
  summed.
- Lifecycle per PROP-013, with permitted transitions enumerated and enforced.
- **Every change to a published listing's price, description, media set or address
  creates a `ListingRevision`** recording actor, timestamp and previous values
  (PROP-014).
- A material price or address change returns the listing to review before the change
  becomes public, with the threshold configurable (PROP-015).
- Listings expire automatically with a warning beforehand (PROP-016).
- A short-stay listing is not publishable without at least one active rate plan and
  bookable availability (PROP-018). Phase 6 provides those; until then this condition
  fails closed, which is correct.

### 3. The publish gate

Specified as **one atomic evaluation** so that no caller can satisfy some conditions and
skip others. Read PROP-020 and PROP-021 before writing it.

Publication is denied unless **all** of:

1. The organization is active.
2. Required verifications are approved and in date.
3. Where the market requires it, the agency licence is valid.
4. The publisher holds ownership or an active in-date mandate for that property **and
   that intent**.
5. The listing passes completeness rules for its intent and property type.
6. At least one approved media item exists.
7. Moderation has passed where required for that supply class.

Implementation rules:

- Evaluated inside the publish use-case, in one transaction.
- Returns **every** unmet condition, not the first. The error carries them in
  `unmetConditions`.
- **Not bypassable by a direct state write.** The `published` status is set only by this
  use-case. Add a test that proves no other path reaches it.
- Loss of any condition after publication withdraws the listing automatically within a
  bounded period, reason recorded, organization notified (PROP-022). Drive this from
  outbox events emitted by Phase 2's mandate, licence and organization transitions.
- A listing withdrawn by gate failure is restorable without re-entering content
  (PROP-023).

### 4. Media (`src/modules/media`)

- Signed upload intent issued by the API before the file arrives, recording the intended
  listing or property (PROP-025).
- Validated by actual content, virus scanned, unpublished until both pass (PROP-026).
- **Location and device metadata stripped** before anything is served (PROP-027).
- Derivative variants generated asynchronously through the outbox; the original upload is
  never served publicly (PROP-028).
- The uploader confirms the right to publish, recorded with the media row (PROP-030).
- Video and tour links restricted to an allowlist of providers (PROP-032).
- A failed or corrupted upload leaves no partially published media and returns a specific
  error (PROP-033).

### 5. Address privacy

Easy to get wrong and hard to undo.

- Each listing carries a display policy: full address, street only, or approximate area.
  **The default for residential supply is not full address** (PROP-034).
- Where the policy is not full address, the public API, the map, the partner feed and the
  search index receive only the permitted precision, and **the precise coordinate is
  never present in a public response payload at all** (PROP-035). Withhold it in the
  serialiser; do not round it in the response.
- Approximate display uses a deterministic offset or an area centroid and **must not be
  reversible by repeated queries** (PROP-036). A random offset per request averages out
  to the true point.
- The precise address is released to a specific user only on an accepted viewing or a
  confirmed booking, and the release is logged (PROP-037).

## Contracts to export

`PropertyType`, `ListingIntent`, `PriceBasis`, `ListingStatus`, `AddressDisplayPolicy`,
`MediaStatus` (already present), plus request and response types. The public listing
response type must make it impossible to include a precise coordinate.

## Tests

**Unit**

- Completeness rules per intent and property type.
- Approximate-location derivation is deterministic for the same listing and not
  reversible across many samples.
- Listing state machine, including refused transitions.

**Integration**

- The publish gate denied once **per condition**, each in isolation.
- Loss of each condition after publication withdraws the listing.
- A revision row is written for every material change.
- Archive rather than delete for a property that has carried a listing.

**End-to-end**

- Create property, unit, listing, submit, fail the gate, fix, publish, appear in a read.
- Attempt to set `published` by every other route and be refused.
- A public read of a listing with each address policy returns only the permitted
  precision, asserted on the serialised payload.
- Media: corrupted file, oversized file, mislabelled content type, unscanned file.
- Cross-organization denial on every new identifier route.

## Evidence to record

Closes most of INV-D:

- **INV-D1** publication denied with a complete list of unmet conditions.
- **INV-D4** organization suspension removes listings from search, feeds and direct links
  while preserving existing bookings.
- **INV-D5** a direct state write bypassing the gate is impossible through any endpoint.
- **INV-D6** no interface describes an accepted offer as a transfer of title. Inspection,
  recorded.
- **INV-D7** re-confirm with listings in place.

## Do not

- Do not let the precise coordinate leave the server for a listing whose policy forbids
  it, even rounded. Withhold the field.
- Do not implement search here. Phase 4.
- Do not implement rate plans or availability here. Phase 6.
- Do not allow a listing to be published by setting a status field directly, anywhere.

## Done when

`pnpm verify` passes, PROP rows read `verified`, INV-D1 and D4 to D7 are green, OpenAPI
and Postman regenerated and committed.
