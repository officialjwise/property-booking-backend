# Phase 3 evidence: properties, units, listings, the publish gate, media, address privacy

Requirements: PROP-001 to PROP-037. Invariants: INV-D1 and INV-D4 to INV-D7, and the
listing halves of INV-D2 and INV-D3 that phase 2 left to this phase.

Rows marked † in the traceability matrix reconstruct their requirement text from the
phase 3 prompt, because `SRS-PMTP-001` is not in this repository: PROP-002, PROP-005,
PROP-011, PROP-017, PROP-019, PROP-024, PROP-029 and PROP-031. Check them against the SRS.

## Read this first: what phase 3 does not close, and why

| Item                                                                                      | State                      | Why                                                                                                                                                                                                                                                                              |
| ----------------------------------------------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| INV-D4: suspension removes listings from search, feeds and direct links, bookings kept    | In progress                | Direct links are proven: the public read checks the organization's standing at the instant of reading, so a suspended organization's listings and photos are hidden before any reaction runs. Search (phase 4), partner feeds (phase 8) and bookings (phase 6) do not exist yet. |
| PROP-035: every public surface gets only the permitted precision                          | In progress                | The public API is proven on the serialised payload. The map and search index (phase 4) and partner feeds (phase 8) must build their locations with `publicLocation`, which leaves the precise coordinate out rather than rounding it.                                            |
| PROP-037: the precise address released only on an accepted viewing or a confirmed booking | In progress                | The release, its log and its refusal are built and tested. With no viewings or bookings yet, nothing registers a ground, so every request is refused: it fails closed. Phases 5 and 6 register `AddressReleaseGrounds`.                                                          |
| PROP-018: a short stay needs an active rate plan and bookable availability                | Verified as failing closed | Phase 6 registers `ListingConditionProviders.provideShortStayBookability`. Until then no short stay publishes, which the prompt names as correct.                                                                                                                                |

### What a human should know before this reaches production

- **No listing with a photo can publish in production today.** No malware scanner is
  contracted, so `MALWARE_SCANNER=fail_closed` (the default, and the only production
  value) leaves every uploaded photo quarantined, never approved. The gate's condition 6
  needs an approved photo or link. A video or tour link from an allowlisted provider
  satisfies it, since a link is not uploaded. Contracting a scanner is a provider decision
  for a human (`CLAUDE.md`, working unattended); nothing here claims one.
- **Review is required for every intent by default** (`LISTING_REVIEW_REQUIRED_INTENTS`).
  Nothing publishes until a moderator approves the version being published.

## Slice 1: properties and units (PROP-001 to PROP-009)

Migration `1796280000000-PropertyModelAndUnits` extends the identity-only `properties`
table phase 2 created, with `ALTER TABLE`. It found none of the columns phase 2 was not
allowed to model (address, coordinates, time zone, type, tenure, units, capacity, media,
publication state).

| Claim                                                                                     | Proof                                                                          |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| The whole model, or identity only: never half (PROP-001)                                  | `properties.spec.ts`: `properties_model_complete` refuses a half-described row |
| Coordinates stored exactly; a seventh decimal refused, never rounded (PROP-004, PROP-005) | `property-model.spec.ts`, `properties.spec.ts`                                 |
| The PostGIS point kept in step, including against a direct write (ADR-0005)               | `properties.spec.ts`                                                           |
| A single dwelling has exactly one unit, even with two inserts at once (PROP-006)          | `properties.spec.ts`: the trigger locks the property row                       |
| Pooled capacity is a real column (PROP-007)                                               | `properties.spec.ts`                                                           |
| Land details on land only; the title reference never public (PROP-008, INV-D7)            | `properties.spec.ts`, `public-listings.spec.ts`                                |
| Archived, never deleted (PROP-009)                                                        | `properties.spec.ts`, `publish-gate.spec.ts`                                   |

## Slice 2: listings (PROP-010 to PROP-019)

| Claim                                                                                               | Proof                                                                                         |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| One intent; price is a figure and its basis, fitted to the intent (PROP-010, PROP-012)              | `listing-rules.spec.ts`, `listings.spec.ts` (use-case and `listings_price_basis_fits_intent`) |
| Owner, or mandate holder for that intent; anyone else told the property does not exist (PROP-011 †) | `listings.spec.ts`                                                                            |
| The lifecycle, every permitted and every refused transition (PROP-013)                              | `listing-rules.spec.ts`                                                                       |
| Revisions with previous values; material changes back to review (PROP-014, PROP-015)                | `publish-gate.spec.ts` (description, price, address, media set)                               |
| Expiry with a warning, runs recorded (PROP-016)                                                     | `publish-gate.spec.ts`                                                                        |

## Slice 3: the publish gate (PROP-020 to PROP-024)

### INV-D1: publication denied with a complete list of unmet conditions

`publish-gate.spec.ts` sets up a listing that passes everything, then breaks exactly one
condition at a time. The refusal names that condition and no other, for each of
`organization_active`, `organization_verified`, `licence_valid`, `authority_held`,
`listing_complete` (with what it lacks), `media_approved`, `review_passed` and
`short_stay_bookable`. `not_taken_down` is proven in `public-listings.spec.ts`. A listing
breaking three conditions at once is refused with all three, and the refusal is audited.
Over HTTP, `catalogue.e2e-spec.ts` submits, fails the gate, fixes the listing and
publishes it.

### INV-D5: a direct state write bypassing the gate is impossible through any endpoint

- The database refuses any write that makes a listing `published` unless the gate's
  transaction-local setting names that listing (`listings_published_only_by_gate`). An
  UPDATE, an INSERT, and the setting naming another listing are all refused
  (`listings.spec.ts`).
- Only one source file sets the setting: `publish-gate.spec.ts` reads every source file
  and finds it in the migration and the gate alone.
- No request body has a status. `catalogue.e2e-spec.ts` tries every other route with
  `status: "published"` and is refused each time, leaving the listing paused. It then
  restores the listing through the gate.

### INV-D2 and INV-D3, the listing halves

`publish-gate.spec.ts`, each after the event is delivered: a revoked mandate, an expired
mandate, an ended licence verification and a suspension each withdraw the published
listing. Each records its cause and reason, and sends one notice; a second delivery sends
none. A listing that still qualifies another way, the owner's own, stays published. A
lapse no event announces, a licence approval running out by date, is withdrawn by
`ListingEligibilitySweep`, whose run is recorded in `job_runs`. The bounded period is the
outbox's delivery time for announced lapses, and `LISTING_ELIGIBILITY_SWEEP_MINUTES` (15)
for silent ones.

## Slice 4: media (PROP-025 to PROP-033)

| Claim                                                                                                                  | Proof                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Upload intent first; token single-use, kept only as a digest (PROP-025)                                                | `media.spec.ts`                                                                                                         |
| Content checked by bytes; quarantined until a clean scan; infected rejected; unscannable kept in quarantine (PROP-026) | `media.spec.ts`, `catalogue.e2e-spec.ts`                                                                                |
| Location and device metadata gone before storage (PROP-027)                                                            | `media.spec.ts` (JPEG EXIF GPS, PNG chunks), `catalogue.e2e-spec.ts`                                                    |
| Variants through the outbox; no route serves an original (PROP-028)                                                    | `media.spec.ts`. Gap: one `display` variant, the stripped image. Resized variants need an image library, not integrated |
| Right to publish confirmed and recorded (PROP-030)                                                                     | `media.spec.ts`                                                                                                         |
| Links from allowlisted providers over HTTPS only (PROP-032)                                                            | `media.spec.ts`                                                                                                         |
| A refused upload: a specific reason, nothing stored or published (PROP-033)                                            | `media.spec.ts`, `catalogue.e2e-spec.ts` (corrupted, oversized, mislabelled, unscanned)                                 |

## Slice 5: address privacy (PROP-034 to PROP-037)

- **PROP-034.** Residential supply defaults to the approximate area. The house number is
  held apart from the street, so "street only" leaves out a field rather than editing text.
- **PROP-035.** `PublicLocation` is a union on `precision`: only `full_address` has
  coordinates. `public-listings.spec.ts` and `catalogue.e2e-spec.ts` assert on the
  serialised payload, under each policy, that the coordinates, house number, digital
  address code and (for the approximate area) the street are absent.
- **PROP-036.** An approximate location is the centre of the property's grid cell (0.01°).
  `public-location.spec.ts` shows it is identical across 1,000 requests, and identical for
  200 points in one cell. The mean of 500 answers is the cell's centre, not the home.
- **PROP-037.** Release is refused without grounds. With a stand-in ground, each release is
  logged with the ground, and the audit entry carries the ground, not the address.

## INV-D6 and INV-D7

- **INV-D6.** `test/unit/inv-d6-title-language.spec.ts` reads the OpenAPI document and
  every contracts source file for language describing an offer as a transfer of title, and
  finds none. The pattern is shown to catch such language before it is used.
- **INV-D7, re-confirmed with listings.** A land listing's title reference is absent from
  its public read. A moderator's review item carries the listing's area only, never its
  street, coordinates or title reference. Phase 2's sweep (`evidence-exposure.e2e-spec.ts`)
  still passes. Its pinned list of the verification module's exports gained five, each
  reviewed: `detectEvidenceType`, `stripImageMetadata`, `MalformedImageError` and the two
  scanner adapters. Each works only on bytes handed to it, and none can open the evidence
  store. Media reuses them.

## Decisions a human might have made differently

- **Review on by default for every intent.** The prompt's gate condition 7 says "where
  required for that supply class" and names no classes. The safer default was chosen; it is
  configurable.
- **Media set changes count as content changes.** A new photo on a listing awaiting
  publication sends it back to review, so the moderator sees the photos that will be
  public.
- **One `display` variant.** It is the metadata-stripped image, not a resized one, rather
  than adding a native image library overnight.
- **Shared file handling exported from verification**, rather than moved to `common/`, to
  avoid restructuring phase 2's module. That changed the INV-D7 sweep's pinned list, by
  review.
- **The approximate location is a grid-cell centre (about 1.1 km)**, rather than a
  per-listing offset. It is chosen so that nothing can be averaged and several listings of
  one property cannot be triangulated.
- **Phase 2's cross-organization test** now leaves the organization-scoped listing and
  property routes to phase 3's. Phase 3's covers every route this phase added, from the
  OpenAPI document.

## Recorded runs

`pnpm verify`, exit 0, on the committed tree. Format, lint, typecheck and build passed:

| Suite       | Files | Tests |
| ----------- | ----- | ----- |
| Unit        | 35    | 1,314 |
| Integration | 25    | 478   |
| End-to-end  | 16    | 169   |

The first full run failed in `identity-authorization.e2e-spec.ts`. Phase 1's allowlist of
public operations did not yet name the two public routes this phase adds, so the
bad-credential sweep treated them as protected, and they answered 404 rather than 401. Both
routes were added to the allowlist with their reasons, and the rerun passed.
