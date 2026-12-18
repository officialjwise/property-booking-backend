# Phase 4 evidence: search, discovery and map

Prompt: [`../../prompts/phase-04-search-and-map.md`](../../prompts/phase-04-search-and-map.md).
Requirements: SEA-001 to SEA-034, NFR-001, NFR-002, NFR-007, SEA-013. No new `INV-*`
items; INV-D4 and INV-D7 are re-confirmed with search in place.

## Read this first: what phase 4 does not close, and why

- **SEA-005 is `in-progress`.** A short-stay search accepts and validates `arrival` and
  `departure`, but cannot yet filter by availability or resolve a stay total, because dated
  inventory is phase 6. Every result carries `stayTotal: null`, and the contract and OpenAPI
  say so. This is the deferral the prompt itself names.
- **SEA-011 (polygon, P1) is `not-started`.** Radius, viewport and named area are built.
- **SEA-030 to SEA-034 (saved searches and alerts, P1) are `not-started`.** The prompt says
  to build them if the phase has room. It did not: the performance work below took the room,
  and an unattended run that half-builds idempotent alerting is worse than one that leaves
  it whole for the next phase.
- **INV-D4 stays `in-progress`.** Search now removes a suspended organization's listings in
  the suspension's own transaction. Partner feeds (phase 8) and booking preservation
  (phase 6) do not exist yet.
- **Map cluster counts are not re-checked per listing as they are served.** Search pages
  and map points are (see "Result integrity"). A cluster is a count, and the removals that
  must not wait (take-down, suspension) are synchronous, so a count can trail only an
  ordinary withdrawal, for at most one outbox delivery.

## Query and filters (SEA-001 to SEA-009)

`GET /api/v1/published-listings`, public, no session needed, and the same answer with or
without one.

- One intent per result set. `intent` is required, and a repeated `intent` is a `422`.
- Full text runs over title, locality, area, property type and description. It is a
  generated `tsvector` (English configuration, weighted A to C) with a GIN index. A
  misspelt `locality` is matched with `pg_trgm` over a trigram GIN index. No `LIKE`.
- Filters: country, administrative area, locality, property types, price range in one
  currency, bedrooms, bathrooms, floor area (normalised to m²), land parcel size and
  tenure, and guests (short stay only).
- Unknown parameters are refused by the global validation pipe (`forbidNonWhitelisted`).
  Cross-parameter rules are refused by `criteriaFrom` with every problem listed at once:
  - a price filter or price order without `currency`;
  - a minimum above its maximum;
  - short-stay-only parameters on another intent;
  - one date without the other;
  - `radiusKm` without `near`;
  - `sort=distance` without `near`;
  - a viewport whose corners are out of order.

Tests:

- `src/modules/search/domain/search-criteria.spec.ts`
- `test/integration/search.spec.ts`:
  - "finds by full text and by a misspelt locality";
  - "applies the … filter, exactly", once per filter, each checked against a SQL count.
- `test/e2e/search.e2e-spec.ts`: "rejects an unknown, malformed or contradictory
  parameter".

## Geospatial (SEA-010, SEA-013) and the map (SEA-014 to SEA-017)

**Every geo operation uses the display point, never the true one.** A listing shown at
less than its full address is located by the centre of its 0.01° display cell. The search
document stores only that point. A radius or viewport filter on the true point could be
shrunk query by query until it pinned the location. On the display point, it can pin
nothing finer than the cell the public read already shows.

**Two strategies sit behind `GeoStrategy`, chosen once at boot by `GeoCapability`:**

- PostGIS: `ST_DWithin` and `ST_Distance` on the display point's geography, through its
  GIST index, measured on the sphere.
- Fallback: the circle's bounding box on the indexed latitude and longitude, then an exact
  haversine on the same sphere radius PostGIS uses.

A viewport is a latitude-longitude rectangle by definition, so both strategies answer it
the same way on the indexed columns.

**The parity test** is `test/integration/search-geo-parity.spec.ts`. Over a 400-point
fixture, at six centres and radii from 1 to 25 km, both strategies return exactly the same
rows as each other and as a haversine oracle computed in the test. They also return those
rows in the same order: nearest first, never going back by more than a millimetre. The grid
puts many points at mathematically equal distances, and those differ only in
floating-point noise. On CI the test also asserts that PostGIS is present, so the PostGIS
side cannot be skipped silently.

**The map** is `GET /api/v1/published-listing-clusters?intent&bbox&zoom`, with the same
filters as search. Three properties make its clusters irreversible. They are set out in
`map-grid.ts` and tested in `map-grid.spec.ts` and the e2e:

1. **Inputs are display points**, so nothing finer than the display cell is in them.
2. **Cells form a fixed global grid** whose edges depend only on the zoom. Each cluster is
   placed at its cell's centre, never at its members' mean.
3. **A cell is counted whole**, members outside the viewport included. Shifting the edge
   across a cell cannot change a count at the moment a listing is crossed.

From zoom 15, a viewport with at most `SEARCH_MAP_MAX_POINTS` listings shows them singly,
each at its display precision. A viewport wider than `SEARCH_MAP_MAX_CELLS` cells at its
zoom is a `422`.

The map and the list use one filter function. `search.spec.ts`, "counts on the map
exactly what the list returns", proves they agree at four zooms.

## Ranking and paid placement (SEA-018 to SEA-024)

**Order is documented in `ranking.ts`.**

- Default order: text relevance when there is text (`ts_rank` on the headline: title,
  place and type; a description-only match still matches, and ranks after those), then
  the quality score,
  then newest, then the listing id.
- The id runs in the same direction as the keys before it, so every order is total. A
  cursor is one signed row-value comparison.
- `search.spec.ts`, "pages by … without repeating or skipping while rows arrive mid-walk",
  covers all six orders. It walks seven at a time while 25 new rows land after page two.
  Nothing is seen twice, and nothing present from the start is missed.

**The quality score is a pure function of the listing** (`ranking.spec.ts`):

- completeness;
- approved photos and links;
- verification (constant today: every public listing has passed the gate);
- engagement, reserved at weight zero until leads and analytics exist.

Freshness is the next sort key, not part of the score, so the score never decays.

**Nothing about the searcher is an input.** The e2e compares an anonymous response with a
signed-in one, byte for byte.

**Promotions are sold through `POST /admin/search-promotions`**, by platform
administrators in person only, and ended with `DELETE`, which keeps the row.

- A live promotion takes a slot at the top of the first page of a search it matches.
- Promoted slots are at most `SEARCH_PROMOTED_MAX_PERCENT` of the page (default 20%).
- Each slot is labelled `placement: "promoted"` in the response body. Every result carries
  `placement`.
- Organic order is never changed by payment. A promoted listing also appears where it
  ranks organically, labelled `organic`.

Tests: `search.spec.ts` ("labels a promoted result, caps the share, and leaves organic
order alone"), `search.e2e-spec.ts` (the label in the body text; organization
administrators refused on all three routes), and `search.policies.spec.ts`.

## Result integrity (SEA-025 to SEA-029, INV-D4, INV-D7)

**`search_documents` is a derived projection.** It is written only from the listing's
public projection (`PublishedListingReader`, the same code as `GET
/published-listings/{id}`), so it cannot hold what the public read would not show. It has
no foreign keys and can be rebuilt.

**Events maintain it** (SEA-026):

- `listing.published` and the new `listing.revised` re-read and write the document.
- `listing.unpublished` removes it.

`listing.revised` is raised:

- on every revision of a published listing;
- on an address-policy change;
- when a unit under a published listing changes (new `PropertyChangeHooks.onUnitUpdated`).

**Synchronous purges** (SEA-027, INV-D4):

- A take-down of a listing deletes its document inside the take-down's transaction, through
  the new `TakedownHooks` in moderation.
- An organization leaving `active` deletes all its documents inside the status change,
  through the new `OrganizationStatusHooks`.
- Re-indexing takes the same content lock and organization row lock that those
  transactions hold, so a delayed index write cannot restore what they removed.

**Query-time guard** (SEA-025): every page of results and every set of map points is
checked against the listings' current standing as it is served (`publicAmong`: published,
organization active, not taken down). A withdrawal still in the outbox is therefore never
shown.

Tests: `search.spec.ts` covers paused, withdrawn and let listings (gone before delivery,
purged after), expired, taken down (purged with no delivery), and suspended (purged with
no delivery).

**No private field** (SEA-028, INV-D7). The search result and map point have no field for:

- the owner or organization;
- a title reference, evidence, or lead data;
- a precise coordinate, except under `full_address`.

The e2e scans every response body under each policy for:

- the fixture's true coordinates, house number, street and digital address code;
- the field names `organizationId`, `titleReference`, `email`, `evidence` and
  `propertyId`.

The request logger now logs a redacted URL. `near`, `bbox`, `lat`, `lng`, `latitude`,
`longitude`, `coordinates` and every sensitive key have their values replaced
(`redaction.spec.ts`), so a searcher's position never reaches a log.

**Enumeration** (SEA-029):

- At most 50 results per page; above that is a `422`, not clamped.
- At most `SEARCH_MAX_RESULTS` (1,000) reachable per query. The cursor carries its depth
  under an HMAC derived from the refresh secret, so it cannot be wound back.
- `SEARCH_THROTTLE_LIMIT` requests per window, per address, to search and to the map each.

Tests: `search-rate-limit.e2e-spec.ts`, `search.e2e-spec.ts` ("caps the page size and the
reachable depth"), `search-cursor.spec.ts`.

## Staleness (NFR-007)

The outbox relay polls every 2 seconds (`OutboxRelayService`). An addition or change
reaches search within one relay interval of its commit. A failed delivery retries with
exponential backoff, up to 8 attempts, and is then marked dead and logged.

Removals that must not wait (take-down, suspension) have zero staleness, because they are
synchronous. Ordinary withdrawals are hidden at query time before their event is
delivered.

`search.spec.ts` shows a published listing absent before delivery and present after it.

## Performance (NFR-001, NFR-002)

`test/performance/search-performance.spec.ts` (in `test/integration/` when this was
written; moved after phase 4 to its own CI job, budgets unchanged) seeds 250,000 synthetic documents with
`test/support/search-volume.ts`, runs `ANALYZE`, then measures through the use-cases. That
is everything a request does except the HTTP framing. The test fails the suite if a budget
is exceeded. The same volume can be put in the development database with `pnpm
db:seed:search-volume`.

Measured on the development machine, 2026-12-03. The machine: Docker Postgres 16 with
PostGIS 3.4, Apple silicon, with the Docker VM limited to 1.9 GiB of memory, so the
catalogue does not fit in cache. CI's runner records its own figures on every run, in the
test's output.

| Measure                                          | Budget | p95      |
| ------------------------------------------------ | ------ | -------- |
| Search, 80 queries over 16 shapes                | 400 ms | 288.0 ms |
| Map viewports (zoom 9 to 16) and a radius search | 600 ms | 306.8 ms |

The slowest single shape is free text matching a third of the catalogue ("garden"). It
must read every matching row to rank them, so its cost is I/O over most of the table: 215
to 295 ms on a quiet host, and up to 800 ms on page 2 with the host loaded. With the
headline vector, ranking reads no more than matching does. The land filters take about
180 ms, and every other shape is below 25 ms. **A human should know this:** on hardware
that cannot cache the index, the most common search words are the shape that will breach
the budget first.

The figures above were taken with the host under load (load average 6 to 8 on 8 cores). Run
cold, straight after the bulk load, on a host loaded that heavily, the same test measured
over 1 s. The test now makes one unmeasured pass of every query before timing, because a
p95 in service is over warm caches, not a cold start. The budgets themselves are unchanged.

The first run of this test failed its budget at 658 ms. The test was right and the design
was wrong, and five things were fixed in turn:

1. **Depth counting.** It counted the rows before the cursor, which recomputed text rank
   for every match. It was replaced by a signed depth carried in the cursor.
2. **Fuzzy locality.** A rare or absent locality made the planner walk the whole intent's
   ranked index looking for matches (371 ms). Resolving names through the trigram index on
   the documents still cost 325 ms under load. Locality names now live in their own small
   table, `search_localities`, kept by a trigger on the index and resolved through its own
   trigram index, which took that shape to 21 ms. The search itself is then an exact match
   on `(intent, locality, rank…)`; area searches use a matching `(intent, lower(area),
rank…)` index.
3. **The keyset as an OR chain.** With mixed directions it evaluated text rank in every
   branch and could not start an index range (662 ms on text page 2). Every order now runs
   one way, and a cursor is a single row-value comparison.
4. **Ranking text on the whole document.** Text is now ranked on a small `headline` vector
   (title, place, type). The full document still decides what matches.
5. **Map clusters read from the heap.** Clusters are now an index-only scan of `(intent,
latitude, longitude)`, which took the map from 1,182 ms to 307 ms.

The test vacuums after its bulk load: a catalogue in steady state has its GIN pending list
merged and its visibility map set.

## Changes to earlier phases' code

All of these are additive. Each is covered by the tests named.

| Change                                                                                                  | Why                                                   | Tests                                                                              |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `TenantScopedRepository.delete`, scoped like `update`                                                   | the index is derived and its rows are removed         | `tenant-scoping-tables.spec.ts`: every table refuses another organization's delete |
| `SystemTask` `search-index`                                                                             | the index's own scope                                 | —                                                                                  |
| `search_documents`, `search_promotions` in the lint list and the scoping proof                          | ADR-0008                                              | `tenant-scoping-tables.spec.ts` (keyed by `listingId` for documents)               |
| `TakedownHooks` (moderation), `OrganizationStatusHooks` (organizations)                                 | synchronous purge, SEA-027, INV-D4                    | `search.spec.ts`                                                                   |
| `ListingEvent.Revised`, `ListingLifecycle.announceRevised`, `PropertyChangeHooks.onUnitUpdated`         | the index follows changes to a published listing      | `search.spec.ts` ("follows a revision")                                            |
| `PublishedListingReader` (the public read, in the caller's transaction); `ListingDirectory.publicAmong` | one projection for the read and the index             | `public-listings.spec.ts`, `search.spec.ts`                                        |
| `PublicListing.land` (parcel size and tenure, never the title reference); `PropertyFacts` land fields   | SEA-007                                               | `public-listings.spec.ts` (no title reference), `search.spec.ts`                   |
| `truncateAll` keeps PostGIS's `spatial_ref_sys`                                                         | emptied, every spherical distance fails for SRID 4326 | every integration suite                                                            |
| Phase 1's public allowlist gains the two search routes                                                  | they are public by design                             | `identity-authorization.e2e-spec.ts`                                               |

**One phase 3 assertion was changed, after review.** `public-listings.spec.ts` asserted
that the word `tenure` never appears in a public read. That pinned "no land block at all",
which was true in phase 3. PROP-008's requirement is narrower: only the title reference is
never shown. The assertion now pins the land block to exactly `{ parcelSizeSqm, tenure }`.
Its title-reference assertions are unchanged.

## Decisions a human might have made differently

1. **Geo on the display point.** Radius, viewport, distance order and the map all use the
   point a listing is displayed at, not its true point. A radius search near a cell edge
   can therefore include or miss a listing by up to half a cell (about 800 m). That is the
   price of SEA-015. The alternative, filtering on the true point, leaks it.
2. **A promoted listing also appears organically.** Excluding it from organic results would
   let payment change organic pages. Deduplicating only the shown slots would make page 2
   depend on promotions starting or ending mid-walk.
3. **Promotions only on the first page, at the top**, and only by platform administrators.
   No self-serve purchase exists; that is a product decision.
4. **The cursor-signing key is derived from `JWT_REFRESH_SECRET`** by HKDF with its own
   label, the pattern `auth-keys.ts` uses. Rotating that secret invalidates open search
   cursors, which answer `422`, and a client starts again.
5. **Rate limiting is per route.** The throttler keys its counters per handler. 60 a minute
   to search and 60 a minute to the map, per address.
6. **English full-text configuration.** It stems place names too ("Cantonments" →
   "canton"), consistently on both sides of the match. Fuzzy locality matching is separate,
   on the `locality` parameter.
7. **Short-stay dates are accepted and validated, not ignored.** Ignoring them would break
   SEA-009. Filtering on them is impossible until phase 6. The contract says which is
   happening.
8. **Saved searches deferred** (see above).

## Recorded runs

- `pnpm verify`, 2026-12-03, exit code 0: unit 41 files and 1,364 tests; integration 28
  files and 522 tests; e2e 18 files and 178 tests. The latency figures above are from this
  run, inside the full suite.
- `test/performance/search-performance.spec.ts` (then in `test/integration/`): the table above. On CI (pull request
  #16, GitHub's `ubuntu-latest`, PostGIS 16-3.4 service) the same test measured search p95
  176.9 ms and map p95 70.4 ms.
- `test/integration/search-geo-parity.spec.ts`: 7 of 7 passed, against PostGIS 3.4 and the
  fallback.

## Since: dated search (SEA-005, 2026-12-17)

SEA-005 is `verified`. A short-stay search with dates returns only listings a guest could
have for every night, each with the stay's whole price, and says how many are left when a
unit has several and 5 or fewer remain.

- **One rule, in the database.** `pmtp_stay_offers` answers for one listing and one stay.
  The list, the map and the figures on a result all read it, so they cannot disagree.
  `stay-search.spec.ts` compares it with the rules a quote is refused by, over 130 stays of
  a calendar holding every restriction, a gap in the plan and both ends of the horizon.
- **It claims nothing.** A result can be gone a second later. Only an allocation takes a
  night, so INV-A is untouched.
- **`unitsLeft` is null for a single unit and above 5.** A single unit is always the last
  one, so the number would be pressure and not information. Above 5, it would let anyone
  read a host's occupancy day by day. A blocked date and a sold one still read the same
  (RATE-018).
- **The total is for `guests`, or for one** when the search does not say.
- **The price filter and the price order still use the nightly price,** not the total.

Latency at 250,000 listings, 62,500 of them short stays with 30 nights each. 95th
percentile of five runs, on the development machine:

| Search                                               |    p95 | Budget |
| ---------------------------------------------------- | -----: | -----: |
| 3 nights anywhere                                    |   7 ms | 400 ms |
| 7 nights for 4, a misspelt place, newest first       | 193 ms | 400 ms |
| a place with nothing left                            | 190 ms | 400 ms |
| the map of a neighbourhood, 3 nights                 | 124 ms | 600 ms |
| **a country with nothing left**                      |  3.2 s | missed |
| **the map of a city holding all 62,500 short stays** |  2.3 s | missed |

The calendar is read once per candidate, about 25 to 50 microseconds each, so a search that
must ask about tens of thousands of short stays is slow. The last two were at first measured
and printed, but held to no budget; that changed on 2026-12-18, below.

### Budgets for the two that miss, and what the rows say (2026-12-18)

The product owner's ruling: a dated map search is a map viewport search, and "nothing in
this city on these dates" is what someone searching a small city for a busy weekend gets.
Neither is a pathological query, so both are held to a number, and a row that claims the
targets for every search must not stay `verified` while these miss them.

CI's runner, which is the measure, on the two runs that printed them:

| Search                                           | 2026-12-17 | 2026-12-18 |   Budget | Target          |
| ------------------------------------------------ | ---------: | ---------: | -------: | --------------- |
| a country with nothing left (26 nights)          | 1,721.8 ms | 1,748.9 ms | 2,500 ms | 400 ms, NFR-001 |
| the map of a city holding all 62,500 short stays | 1,132.4 ms | 1,142.4 ms | 1,600 ms | 600 ms, NFR-002 |

**Why these numbers.** Both ask about every one of the 62,500 short stays, one calendar at a
time, so each costs that many lookups: about 28 microseconds a candidate for a 26-night stay
and 18 for 3 nights, on CI. The budgets allow 40 and 25.6 microseconds a candidate, 1.4
times what CI measures. So the suite fails if a candidate's lookup grows 40% dearer, or if a
change makes the search ask about more candidates than its place or viewport holds, which is
the regression that would matter. They are ceilings on today's cost, not targets: no
argument from what a person will tolerate gets either to its NFR number, and none is
offered. A machine slower than CI's runner misses them; the development machine measured
3.2 s and 2.3 s.

**What the rows say now.**

- **NFR-002 is `in-progress`,** from `verified`. A map viewport searched with dates over a
  city holding every short stay returns in 1.1 s on CI, not 600 ms. Undated viewports and
  every other dated case meet it (p95 51 to 63 ms, and 84 ms for a dated neighbourhood).
- **SEA-012 is `in-progress`,** from `verified`, for the same reason: it requires geospatial
  queries to meet the NFR family's targets, and that one does not.
- **NFR-001 stays `implemented`,** with a second gap beside the unmeasured 99th percentile: a
  dated search that asks about every short stay in the country and finds none takes 1.7 s.
  It is in the tail, and the tail's own bound is 900 ms at the 99th percentile, which it
  misses as well.
- **SEA-005 stays `verified`.** It asks what a dated search returns and shows, and its tests
  prove every clause; its latency is NFR-001's and NFR-002's.

**How to meet them.** Make a candidate cheaper. Today `pmtp_stay_offers` walks from the
listing to its unit, property and plan before it reads a night: five lookups. Keeping the
unit and its time zone on `search_documents` would make it one, plus the nights. Grouping the
whole calendar first, for every search, was tried on 2026-12-17 and was slower for the
searches people make most, which ask about few candidates; a plan that groups only when the
candidates are many would need the two forms held to each other by `stay-search.spec.ts`.
Neither is built. The dense city cannot happen at the present size of the catalogue, but the
row says what the code does, not what the catalogue holds.

**PostgreSQL's JIT is off for this API's connections** (`session-options.ts`). It compiled
a dated search for 1.2 seconds to save milliseconds.
