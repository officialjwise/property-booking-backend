# Phase 4: Search, discovery and map

> Paste into Claude Code at the repository root. Phase 3 must be complete with its INV-D
> evidence green.

## Context

Search is the product's front door and also a disclosure surface. Two rules govern
everything here:

1. A result never reveals more than the listing's address policy permits.
2. A paid placement is never indistinguishable from an organic result.

PostgreSQL full-text and PostGIS are the launch implementation. At the modelled catalogue
size a search cluster adds an index-sync failure mode for no measurable gain, so the work
is to build well on Postgres and leave a documented seam.

## Requirements to satisfy

**SEA-001 to SEA-034** in full, plus **NFR-001, NFR-002, NFR-007** (latency and index
staleness) and **SEA-013** (the geo strategy from ADR-0005).

## Build

### 1. Query and filters

- Public, no account required (SEA-001).
- Full-text over title, description, locality and property type, using a `tsvector`
  column with a GIN index and `pg_trgm` for fuzzy locality matching. Not `LIKE` (SEA-002).
- **One intent per result set.** Sale, rent and nightly prices are not comparable, so the
  API refuses a request that would mix them (SEA-003).
- Filters per SEA-004, with commercial and land filters per SEA-006 and SEA-007.
- A short-stay search with dates returns only units available and unrestricted for the
  whole range, and shows the **resolved total for that range**, not a headline nightly
  rate (SEA-005). This depends on Phase 6; until then, short-stay search returns the
  listing without a total and says so in the contract.
- An unknown or malformed filter is a `422`, never silently ignored (SEA-009).

### 2. Geospatial

- Radius around a point, bounding box for a viewport, named administrative area
  (SEA-010). Polygon is P1 and PostGIS-only (SEA-011).
- **Two implementations behind one interface**, selected by the `GeoCapability` probe
  that already exists:
  - PostGIS: `ST_DWithin` against the GIST index.
  - Fallback: a bounding box on indexed latitude and longitude, then a great-circle
    filter.
- **Write the parity test.** Both strategies return the same rows for the same fixture.
  Without it the fallback is a second implementation nobody checks (SEA-013).
- Map responses return only the precision each listing's policy permits, and cluster at
  low zoom rather than returning every point (SEA-014).
- **Clustering must not be reversible** to a precise coordinate by zooming, by repeated
  small viewport shifts, or by comparing cluster counts across requests (SEA-015). Think
  about this one properly; it is the subtle disclosure path.

### 3. Ranking and paid placement

- Default ordering is deterministic and documented, with a stable tiebreaker so
  pagination cannot repeat or omit a listing (SEA-018).
- Relevance inputs documented internally: completeness, media quality, verification
  status, freshness, engagement (SEA-020).
- **A promoted result is labelled as promoted in the API response**, not only in a
  rendered page, and never mixed into organic ordering without that label (SEA-021).
- The promoted-slot proportion is capped by configuration, enforced server-side
  (SEA-022).
- Ranking uses no protected or sensitive attribute of the searching user, and price never
  varies by inferred willingness to pay (SEA-023).

### 4. Result integrity

- Never return a listing that is unpublished, withdrawn, from a suspended organization,
  under moderation hold, or failing its publish gate (SEA-025).
- Index updates are event-driven from the outbox, with stated maximum staleness
  (SEA-026, NFR-007).
- **A listing removed for legal or safety reasons is purged from the index synchronously**,
  not on the normal cadence (SEA-027).
- No private field in any response: precise coordinates where disallowed, owner identity,
  internal notes, verification evidence, lead data (SEA-028).
- Rate limited, and protected against one unauthenticated client enumerating the whole
  catalogue (SEA-029).

### 5. Saved searches and alerts

P1, build if the phase has room: SEA-030 to SEA-034. Alert generation must be idempotent
per period so a worker restart cannot send a duplicate (SEA-032), and unsubscribe must
work without signing in (SEA-033).

## Performance

Meet and **measure**: 400 ms at the 95th percentile for non-geospatial search, 600 ms for
a map viewport, over a catalogue of 250,000 published listings (NFR-001, NFR-002).

Build a seed that generates that volume of synthetic listings, and add a performance
check to the integration suite that fails if the budget is exceeded. A latency target
with no test is an aspiration.

## Tests

**Unit**: filter parsing and rejection, cursor encode and decode, ranking score as a pure
function.

**Integration**: parity between the two geo strategies; index excludes every ineligible
listing state; pagination is stable while rows are inserted mid-page; synchronous purge
on legal removal; the performance budget at volume.

**End-to-end**: each address policy returns only permitted precision; promoted results
carry the label in the response body; an unknown filter is rejected; depth and page size
caps are enforced.

## Evidence to record

No new `INV-*` items, but two of Phase 3's are re-confirmed with search in place:
**INV-D4** (suspension removes listings from search) and **INV-D7** (no private field in
a search response).

## Do not

- Do not add Elasticsearch or OpenSearch. Document the seam, do not build through it.
- Do not return an unbounded result set, or an uncapped reachable depth.
- Do not let a promoted placement be distinguishable only by styling.
- Do not round a precise coordinate into a public response. Withhold the field.

## Done when

`pnpm verify` passes, SEA rows read `verified`, the geo parity test and the latency
checks are green, OpenAPI and Postman regenerated and committed.
