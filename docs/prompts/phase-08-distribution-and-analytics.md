# Phase 8: Storefronts, partners, referrals and analytics

> Paste into Claude Code at the repository root. Phases 3 and 7 must be complete with
> their INV-D and INV-B evidence green.

## Context

This phase is how the platform earns from supply rather than from transactions, and how
other sites send it traffic. It is also the phase most likely to damage trust or leak
data, for two different reasons:

- Paid visibility that is indistinguishable from organic results destroys the credibility
  of every result.
- A partner feed built by serialising an entity leaks the next field someone adds.

Partnership comes in three tiers that must not be confused:

| Tier | What                                                         | Status          |
| ---- | ------------------------------------------------------------ | --------------- |
| 1    | First-party branded pages and sister-site deep links         | Build now       |
| 2    | Scoped, read-only outbound feed to a contracted partner      | Build, gated    |
| 3    | Two-way inventory and rate sync with an external marketplace | P2, do not plan |

## Requirements to satisfy

**ADS-001 to ADS-030**, **PRT-001 to PRT-031**, **ANL-001 to ANL-025**, and the remaining
**ADM-012 to ADM-033** (risk, enforcement, support, configuration).

## How to slice this

This phase is too large for one session: about 108 requirements, three new modules and all
six INV-E items. Work it as five slices, each its own pull request, in this order.

| Slice | What                                                      | Why here                                                                          |
| ----- | --------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 1     | Storefronts (section 1)                                   | Self-contained, depends only on phase 2's verification and phase 3's publish gate |
| 2     | Advertising (section 2)                                   | Needs the storefront surfaces to place against, and the ledger for ADS-017        |
| 3     | Subscriptions (section 3)                                 | Entitlements gate what slices 2, 4 and 5 expose, so settle them before the feed   |
| 4     | Partners, the feed and no channel sync (sections 4 and 6) | The highest-risk slice. INV-E1 to INV-E5, and INV-D4 closes here                  |
| 5     | Referrals and analytics (sections 5 and 7)                | Analytics reads everything above, so it goes last                                 |

Slice 4 gets a session of its own and is never combined with another slice. It carries
INV-E1, the serialisation allowlist, which is the single most important line in the
phase, and INV-E5, the check that no built output claims an integration with a named
marketplace.

Each slice ends with its own invariant evidence. Do not defer every INV-E item to slice 4
or 5 and build three slices of surface area first.

## Build

### 1. Storefronts (`src/modules/storefronts`)

- A public page per organization, existing only for an **active, verified** organization
  and disappearing when either lapses (ADS-001, ADS-002).
- Branding limited to approved asset types, moderated before publication, and never
  implying platform endorsement or an affiliation the organization does not hold
  (ADS-003).
- The licence identifier displayed where the market requires it (ADS-004).
- A stable slug, unique, not reassignable for a cooling-off period after release
  (ADS-005).
- No claim about price, yield, guaranteed return or legal status that cannot be
  substantiated. `[GATE-LEGAL]` (ADS-006).

### 2. Advertising

- Campaigns with advertiser, objective, placements, budget with currency, schedule,
  pricing model and state (ADS-008).
- Placements are **explicitly defined inventory slots** with a stated maximum per
  surface, not an open auction over the whole page (ADS-009).
- **Every promoted placement is labelled as promoted in the user interface and in the API
  response**, and the label is not dismissible or visually suppressible (ADS-012). Phase
  4 already requires this of search; make the two agree.
- A campaign only promotes a listing currently passing its publish gate; losing
  eligibility pauses delivery automatically (ADS-013).
- **Budget is enforced server-side with a hard cap.** Stop delivery at the cap rather
  than overspending and reconciling later (ADS-014).
- Impressions and clicks deduplicated and bot-filtered, with the method documented
  (ADS-015).
- Advertisers see only their own performance, never another's spend or bid (ADS-016).
- Billing posts to the ledger on the same immutable basis as any other revenue (ADS-017).
- **Targeting uses no protected attribute, no inferred sensitive characteristic and no
  precise location of an individual** (ADS-018).
- No third-party ad network, tracker or pixel without a completed privacy assessment.
  `[GATE-DPIA]` (ADS-019).

### 3. Subscriptions

> **Re-pointed by ADR-0010 (settled 2026-12-11).** A subscription buys capability, never
> listing count. Listings are billed per listing per month under ADR-0010, whatever the
> tier.
>
> - Read ADR-0010's "Settled after acceptance" before building this section.
> - The "listing quota" entitlement and the quota-based downgrade below are not to be
>   built.
> - Rewrite ADS-020 to ADS-024 to describe tiers by features and credits:
>   - promoted placement;
>   - analytics depth;
>   - storefront features;
>   - advertising credits.
> - Never describe a tier by listing counts.
> - Mark every rewritten text `[DERIVED]`, and list every row you touch.
>
> Do not reconcile subscriptions with per-listing fees. There is no quota, allowance or
> overage anywhere.

These four bullets are rewritten under ADR-0010. Mark each `[DERIVED]` in the
traceability matrix, and list every row touched.

- `[DERIVED]` A subscription grants named entitlements: storefront tier, promoted
  placement access, analytics depth, advertising credits, feed access, staff seats
  (ADS-020). Never a listing count, allowance, quota or overage.
- `[DERIVED]` Entitlement checks in the use-case layer, taking effect on the next request
  rather than the next cache refresh (ADS-021).
- `[DERIVED]` **A downgrade never silently deletes content, and never touches supply.**
  Capability lost at the lower tier is switched off with an explanation and a route to
  restore. No listing is paused, hidden or withdrawn by a subscription change: a
  listing's visibility is decided by the publish gate and its listing fee alone
  (ADS-022).
- `[DERIVED]` Recurring billing idempotent per period, posting to the ledger, producing
  an invoice (ADS-023). A failed charge enters a documented dunning sequence, and
  entitlement is lost only after it completes. Listing fees, listing invoices and listing
  visibility are unaffected by a subscription lapsing (ADS-024).

### 4. Partners (`src/modules/partners`)

- A partner record with legal name, type, contact, contract reference, contract dates,
  approved scope, rate limits and state (PRT-001).
- **Credentials separate from any user account**, issued per environment and per
  integration, revocable individually, stored hashed or in a secret manager, shown once,
  rotatable with an overlap period (PRT-002, PRT-003).
- **Default scope is empty.** No access until a contract reference and an approved scope
  are recorded (PRT-005).
- Contract expiry disables credentials automatically rather than relying on a manual step
  (PRT-007).
- The feed is **read-only** and exposes only fields in that partner's approved scope
  (PRT-008).
- **Field-level scope enforced by a serialisation allowlist**, so adding a field to an
  entity cannot leak it to a partner by default (PRT-010). This is the single most
  important line in the phase.
- Never any personal data of a seeker, guest, owner or agent; never verification
  evidence, internal notes, lead data, or a precise coordinate where the listing policy
  forbids it (PRT-009).
- Only published, gate-passing listings, with withdrawal propagating within a bounded
  period (PRT-011).
- Incremental retrieval by change cursor, with deletions signalled explicitly rather than
  by omission (PRT-012).

### 5. Referrals

- Trackable deep links for first-party sister sites and approved partners (PRT-015).
- An affiliate link carries a partner identifier, optional campaign and **a signature
  preventing forged attribution** (PRT-016).
- Attribution recorded on first arrival with source, timestamp and landing target, held
  for a configurable window (PRT-017).
- **Last touch within 30 days, documented, applied consistently, and never
  double-attributing one conversion to two partners** (PRT-018, DEC-21).
- Lawful basis recorded; no cross-site tracking of an individual. `[GATE-DPIA]`
  (PRT-020).
- Self-referral, internal traffic and known bots excluded, with the rules documented
  (PRT-022).

### 6. Channel synchronization: do not build

PRT-023 to PRT-031 are **P2 and gated**. For this phase:

- The adapter interface and the `ChannelMapping` shape may exist behind
  `FEATURE_CHANNEL_SYNC`, off by default.
- **An unconfigured adapter reports `unconfigured` in the back office. Never
  `connected`, never `pending`, never `syncing`** (PRT-024).
- **No string anywhere in the product, the admin interface, the documentation or the
  marketing claims an active integration with Booking.com, Airbnb, Rightmove, Zoopla or
  any other named marketplace** (PRT-025). Add a test that greps the built output for
  those names outside this specification context.
- Before any work is scheduled on a specific connector, that marketplace's current
  connectivity programme status is verified in writing (PRT-026).
- The platform never scrapes, copies, caches or republishes a third party's listings, and
  no such capability is built (PRT-031).

### 7. Analytics

- A documented event taxonomy; **no event is emitted that is not in it** (ANL-001).
- Business events derive from domain events through the outbox, so analytics cannot
  record something the database did not commit (ANL-002).
- Events never carry a credential, full payment identifier, verification evidence,
  precise coordinate, message body or personal contact detail (ANL-004).
- **Every metric has a written definition** naming numerator, denominator, filters, time
  basis and transaction type (ANL-007).
- **No metric combines lead, viewing, booking and payment counts into one figure.**
  Conversion is always stated from one named stage to another (ANL-008). This is the most
  common reporting failure in products of this shape.
- Monetary metrics per currency, never summed across currencies without a stated
  conversion basis and date (ANL-009), and **computed from the ledger** (ANL-010).
- Gross booking value, net revenue, platform commission and host earnings each separately
  defined and reported (ANL-011).
- Stay-date metrics use the property's local calendar date, not a server timestamp
  (ANL-012).
- Tenancy scoping on every analytics query path, same as the transactional path
  (ANL-019), with small-cell suppression (ANL-020).

## Tests

**Unit**: attribution window and last-touch selection; budget cap arithmetic; metric
definitions as pure functions.

**Integration**: scope allowlist holds when a new entity field is added; feed excludes
every ineligible listing state; attribution signature rejects a forged link; budget cap
stops delivery exactly at the cap under concurrency.

**End-to-end**: partner authenticates and reads only its scope; a second partner cannot
read the first's data; an unconfigured adapter reports unconfigured; promoted results
carry the label in the response body.

## Evidence to record

**All six INV-E items**, with INV-E1 and INV-E5 given particular attention:

- **INV-E1**: add a field to a listing entity and prove it does **not** appear in a
  partner payload without an explicit scope change. Write the test so it fails if someone
  switches the feed to entity serialisation.
- **INV-E5**: an automated check over the built output and the documentation for claims
  of integration with a named marketplace.

## Do not

- Do not build two-way channel synchronization.
- Do not serialise an entity into a partner response.
- Do not let a promoted placement be distinguishable only by styling.
- Do not target advertising on any protected attribute or on an individual's location.
- Do not add a third-party tracker before `[GATE-DPIA]` closes.
- Do not report a conversion rate that spans two different transaction types.

## Done when

`pnpm verify` passes, ADS, PRT, ANL and the remaining ADM rows read `verified`, all six
INV-E items are green, OpenAPI and Postman regenerated and committed. At this point every
invariant has evidence and the P0 scope is closed.
