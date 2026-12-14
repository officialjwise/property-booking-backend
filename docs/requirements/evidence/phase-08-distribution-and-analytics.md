# Phase 8 evidence: storefronts, advertising, subscriptions, partners, referrals, analytics

Requirements: ADS-001 to ADS-030, PRT-001 to PRT-031, ANL-001 to ANL-025, ADM-012 to
ADM-033. Invariants: INV-E1 to INV-E6.

**Built: slice 1, storefronts (ADS-001 to ADS-006), and slice 2, advertising (ADS-008 to
ADS-019).** Subscriptions, partners, referrals and analytics are not started. Neither
slice closes an invariant item; ADS-014, the budget cap, is held to the invariants'
standard all the same.

## Progress of the unattended run of 2026-12-14 (slices 2 to 5)

Written as the run goes, so the morning review does not depend on its transcript.

- **Slice 2, advertising: merged** as pull request #51, squash commit `3414895`, after all
  five CI checks passed. Migration `1797100000000-Advertising`. Also closes FEE-013.
  - Built: the migration, contracts, rules, use-cases, delivery, billing, controllers,
    and the unit, integration and e2e tests. The [slice 2 section](#slice-2-advertising-ads-008-to-ads-019-and-fee-013)
    holds the evidence.
  - The concurrency spec found a deadlock between a budget change and a racing
    delivery, fixed in the trigger's lock order, not in the test.
  - The e2e found a click token with a second spelling that verified. Fixed, with a
    unit test.
  - The first mutation run, 17 mutations, left three survivors:
    - M5a and M5b each remove one half of a deliberate pair of impression guards. The
      other half catches the repeat alone, and removing both (M5) is caught.
    - M4a, the campaign's row lock, hid a real race: a delivery could be charged to a
      campaign whose pause committed while the delivery waited.
  - A test now forces that interleaving, and another races eight clicks on one token.
    The second run, which adds M6a and M6b, is the one recorded.
- **Slice 3, subscriptions: in progress** on `feat/subscriptions-entitlements`, migration
  block `1797200000000`. Built from ADS-020 to ADS-026 and ORG-027 as CR-001 amends them;
  ORG-028 is withdrawn.
- Slices 4 and 5: not started.

Every ADS row is judged against SRS-PMTP-001's statement, read from the PDF. Slice 1's
rows were reconstructed from the phase prompt until the reconciliation of 2026-12-14
corrected them. Slice 2's were written from the PDF from the start. Where the phase
prompt and the specification differ, the specification was followed, and the slice's
section lists each difference.

## Read this first: what a human should know before this reaches production

This list is slice 1's. Slice 2 has its own, at the head of its section:
[slice 2 before production](#read-this-first-slice-2-before-production).

- **ADS-006 is behind `[GATE-LEGAL]`.**
  - The content standard that storefront text is screened against ships as a marked
    placeholder, `placeholder-2026-12`. Its text opens with "PLACEHOLDER WORDING: NOT
    REVIEWED BY COUNSEL".
  - Production refuses it twice:
    - at boot, in the environment schema, when `STOREFRONT_CONTENT_STANDARD_VERSION`
      names a `placeholder…` version;
    - at run time, in `StorefrontContentStandards.current`, when the database row is
      marked a placeholder.
  - So production accepts no storefront content until a platform administrator adds
    counsel's wording with `POST /admin/storefront-content-standards` and the deployment
    names that version. This needs no code change. It is the pattern the offer-acceptance
    wording set (LEAD-018).
- **The screened phrases are a placeholder too.**
  - The list in the shipped standard is a first guess at the claims ADS-006 names:
    guaranteed returns, yield, "risk-free", title claims and the like.
  - Counsel's version should replace the list, not only the wording. A moderator still
    reads every revision; the screen only catches the obvious cases before a moderator
    spends time on them.
- **Production has no malware scanner contracted.**
  - Logos and banners go through the same `ProfileImageFiles` path as organization
    logos. Under `MALWARE_SCANNER=fail_closed`, every image stays `quarantined`, and the
    database refuses a revision that names one.
  - Until a scanner is contracted, a production storefront can be public only without
    images. This is the same provider decision phase 3 recorded for listing photos.
- **Agencies in a licensing market need a valid licence to have a storefront at all.**
  ADS-004 says the licence "displayed where the market requires it". An agency storefront
  that would have to show a licence and has none is not public (`licence_valid`). It does
  not appear without one. This decision is recorded below.

## How a storefront becomes public, and stops being public

A storefront is public at an instant exactly when all of these hold at that instant.
`StorefrontVisibility.evaluate` reads every condition on each request; nothing is stored,
cached or set by a job.

| Condition (`StorefrontCondition`) | Source                                                                                                                     |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `organization_active`             | `EligibilityQueries.organizationConditions`, the publish gate's own check                                                  |
| `organization_verified`           | the same call: the organization's legal verification approved and in date at the instant                                   |
| `licence_valid`                   | where `requiresPractisingLicence` holds: at least one active member with a valid licence (`AgentLicences.validLicencesOf`) |
| `content_approved`                | a revision a moderator approved                                                                                            |
| `not_taken_down`                  | the organization's profile is not taken down (TRU-029)                                                                     |

### ADS-002: the publish gate's shape, reused

The prompt asked for the publish gate's conditions to be reused, not written a second
time. `EligibilityQueries` had a private `evaluate` that checked organization status and
legal verification inline. Those two checks moved into a public method,
`organizationConditions`, and `evaluate` now calls it. The publish gate's behaviour is
unchanged: `publish-gate.spec.ts` passes as before. The storefront calls the same method.

| Claim                                                                    | Proof                                                                                                                                        |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| One method answers for both surfaces                                     | `storefronts.spec.ts`, "reuses the publish gate's organization conditions": one stubbed answer refuses both the storefront and a publication |
| Suspension hides it before any event or job runs; reinstatement restores | `storefronts.spec.ts`, through `SuspendOrganizationUseCase` and `ReinstateOrganizationUseCase`                                               |
| The legal verification lapsing hides it at `valid_until` exactly         | `storefronts.spec.ts`: public 1 ms before, `404` at the instant                                                                              |
| A direct database write hides it, with no use-case involved              | `storefronts.spec.ts`: `UPDATE organizations SET status = 'suspended'`, and `UPDATE verification_cases SET valid_until = …`                  |
| The page, its listings and its images agree                              | one function, `liveStorefront`, decides all three; `storefronts.spec.ts` shows listings `404` with the page                                  |

## ADS-003: branding, moderation, no endorsement

| Claim                                                                                            | Proof                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Two asset types only, logo and banner, JPEG or PNG, metadata stripped, scanned                   | `storefront_assets_kind_valid`; `storefronts.spec.ts` (the served logo carries no `GPSLatitude` or the address in its EXIF)                              |
| A revision names only its own scanned asset of the right kind, whatever the caller               | `storefront_revisions_assets_approved` (trigger); `storefronts.spec.ts` by use-case and by `INSERT`                                                      |
| Born waiting for review; decided once; content never edited after; never deleted                 | `storefront_revisions_guard`; `storefronts.spec.ts` by use-case and by `UPDATE`/`DELETE`                                                                 |
| Never decided by its author                                                                      | `storefront_revisions_decided_by_another`; the use-case refuses it too                                                                                   |
| Nothing changes publicly until approval; a rejected revision never shows                         | `storefronts.spec.ts`, `storefronts.e2e-spec.ts`                                                                                                         |
| An approved image only is served publicly                                                        | `storefronts.spec.ts`: a submitted revision's banner is `404`                                                                                            |
| No endorsement wording: phrases such as "verified by", "endorsed by", "official partner" refused | `storefront-rules.spec.ts`; `storefronts.spec.ts` and `storefronts.e2e-spec.ts` (`STOREFRONT_CLAIM_REFUSED` lists every finding)                         |
| No endorsing slug, e.g. `verified-homes` or `official-mensah`                                    | `storefront-rules.spec.ts`, `storefronts.spec.ts`, `storefronts.e2e-spec.ts`                                                                             |
| No affiliation the organization does not hold                                                    | there is no free-text affiliation field. The only affiliations shown are computed trust signals (its legal verification) and licences, read from phase 2 |
| Only moderators decide; only an organization's administrators submit                             | `storefront.policies.spec.ts`; `storefronts.spec.ts`; `storefronts.e2e-spec.ts`                                                                          |

## ADS-004: the licence where the market requires it

Phase 2's rules decide this, unchanged:

- `requiresPractisingLicence` says which organization types in which markets need a
  licence;
- the agent-profile licence status says whether a licence is valid.

`AgentLicences.validLicencesOf` lists the valid licences of active members. The public
page shows each licence's number, class, issuing authority and expiry date, and nothing
else from the profile.

| Claim                                         | Proof                 |
| --------------------------------------------- | --------------------- |
| An agency in Ghana shows its agent's licence  | `storefronts.spec.ts` |
| An owner is asked for none                    | `storefronts.spec.ts` |
| The only licence lapsing hides the storefront | `storefronts.spec.ts` |

## ADS-005: a stable slug, cooled off in the database

The database clock dates every claim, release and reservation (`now()` in
`storefront_slugs_guard`). A caller cannot choose any of these dates: a supplied
`claimed_at` is overwritten. The cooling-off period is 90 days, held in one immutable
function, `pmtp_storefront_slug_cooling_off()`.

| Claim                                                                                              | Proof                                                                                                            |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| One holder at a time; one current slug per storefront                                              | `storefront_slugs_held_uniq`, `storefront_slugs_current_uniq`                                                    |
| A released slug refused to another organization inside the window, **whatever the caller**         | `storefront_slugs_cooling_off` exclusion constraint; `storefronts.spec.ts`: by use-case, and by direct `INSERT`  |
| A backdated claim gets no further                                                                  | `storefronts.spec.ts`: `claimed_at` set to 2020 is overwritten, and the insert is refused                        |
| A claim cannot be born released; a release cannot be undone, shortened or moved; no row is deleted | `storefront_slugs_claimed_unreleased`, `storefront_slugs_release_only`, no-delete trigger; `storefronts.spec.ts` |
| The fixed test clock does not move the window                                                      | `storefronts.spec.ts`: a year on the application clock, still refused                                            |
| Free to another organization after the window, not a day before                                    | `storefronts.spec.ts`: history written 91 and 89 days back with the guard off for that write only                |
| The organization that released it may take it back                                                 | the exclusion compares `organization_id WITH <>`; `storefronts.spec.ts`                                          |
| The old address shows nothing at once                                                              | `holderOf` reads unreleased claims only; `storefronts.spec.ts`, `storefronts.e2e-spec.ts`                        |

## ADS-006: no unsubstantiated claim, `[GATE-LEGAL]`

| Claim                                                                            | Proof                                                                                             |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| The placeholder is marked, by flag and by name                                   | `storefront_content_standards_placeholder_named`; `storefronts.spec.ts`                           |
| Production refuses it at boot                                                    | `env.schema.spec.ts`                                                                              |
| Production refuses it at run time, and a missing version refuses everything      | `storefronts.spec.ts`                                                                             |
| Every revision records the standard it was screened under                        | `storefronts.spec.ts`, `storefronts.e2e-spec.ts`                                                  |
| Counsel's wording goes in as a new version, with no code change, and is enforced | `storefronts.spec.ts`; `POST /admin/storefront-content-standards` is platform administrators only |
| A version never changes                                                          | append-only trigger; `storefronts.spec.ts`                                                        |
| A refusal is audited in its own transaction, so the record survives              | `storefronts.spec.ts` (`storefront_revision.refused`)                                             |

## Privacy: a storefront is a public surface

The prompt asked for storefronts to be added to the existing sweeps rather than new ones.
They were.

- **The address-privacy sweep** (`test/integration/public-listings.spec.ts`). It
  publishes an approximate-area rent and a land sale with a title reference, then has a
  seeker enquire with a phone number. It proves:
  - each listing on the storefront is exactly the listing's own public read;
  - the storefront page and its listings carry none of the precise coordinates, house
    number, street, national address code or title reference;
  - they carry no verification evidence id, storage key or text;
  - they carry neither the seeker's id, email or phone number nor the owner's email.
- **The evidence-exposure sweep** (`test/e2e/evidence-exposure.e2e-spec.ts`). Its world
  now gives the organization a live storefront with a logo uploaded carrying GPS EXIF.
  Getting there needs a verified licence, which adds a fourth piece of evidence, a
  licence certificate, so the evidence count rose from three to four. Every GET in the
  OpenAPI document, the new storefront routes included, is swept as an anonymous caller
  and as a moderator. Nothing leaks. The sweep also asserts that the storefront, its
  listings and its logo answered `200`, so there was something to leak into.
- **Tenant scoping** (`test/integration/tenant-scoping-tables.spec.ts`, ORG-006). The four
  organization-owned storefront tables are listed for the lint rule and proven like
  every other: a query with no filter of its own returns only the caller's rows, and a
  write cannot reach another organization's row. Nothing is read across tenants except
  the public read, which names the one organization whose storefront is asked for.
- **Authorization on every route** (NFR-026).
  - `identity-authorization.e2e-spec.ts`: the four public storefront reads are added to
    its allowlist of operations open without a session, each with its reason. Every
    other storefront route refuses no session and every bad credential.
  - `organization-authorization.e2e-spec.ts`: the storefront prefix is listed with the
    later phases' prefixes.
  - `storefronts.e2e-spec.ts`: takes every route under
    `/organizations/{organizationId}/storefront` from the OpenAPI document. Another
    organization's administrator gets `404` on each, and the victim's slugs, revisions
    and assets are unchanged.
- **Guest personal data** lives in bookings. No storefront query reads a booking, an
  enquiry, a lead or a conversation; listings come only through phase 3's
  published-listing read.

## Guards removed in slice 1: what fails

Each guard was removed in turn by editing the migration, or the shared method, on a
scratch database. The suites were run, then the file was restored. Suites run:
`test/integration/storefronts.spec.ts` (27 tests) and `test/e2e/storefronts.e2e-spec.ts`
(4 tests at the time; the cross-organization test was added after). M5 also ran `test/integration/publish-gate.spec.ts`.

| Mutation | Removed                                                                     | Integration fails                     | e2e fails | Tests that fail                                                                                                                                                                                                                                                    |
| -------- | --------------------------------------------------------------------------- | ------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| M1       | exclusion constraint `storefront_slugs_cooling_off`                         | 3 of 27                               | 1 of 4    | the cooling-off refusal through the use-case; the same by direct `INSERT`, "whatever the caller"; free after the window and not a day before; e2e: another organization refused a released slug                                                                    |
| M2       | trigger `storefront_slugs_guard`                                            | 5 of 27                               | 2 of 4    | the release dated and reserved; refused through the use-case; taken back by its own organization; refused by direct `INSERT`, backdated or born released; the window test (it disables the trigger by name); e2e: the journey's slug move, and the rival's refusal |
| M3       | trigger `storefront_revisions_guard`                                        | 2 of 27                               | 0 of 4    | an asset of the wrong kind, of another organization or unscanned, named by direct `INSERT`; a decided revision edited or re-decided by direct `UPDATE`. The use-case's own checks keep the e2e green, which is why the trigger exists: the SQL tests are the proof |
| M4       | check `storefront_revisions_decided_by_another`                             | 1 of 27                               | 0 of 4    | the self-approval by direct `UPDATE`. The use-case refuses it too, so the e2e stays green                                                                                                                                                                          |
| M5       | the legal-verification check in `EligibilityQueries.organizationConditions` | 3 of 53 (with `publish-gate.spec.ts`) | 0 of 4    | the storefront's lapse at `valid_until`; its lapse by direct write; **and** the publish gate's `organization_verified` refusal. One edit breaks both surfaces: there is one set of conditions, not two                                                             |

## Decisions a human might have made differently (slice 1)

- **A licensing market's agency with no valid licence has no public storefront.** The
  prompt says "the licence identifier displayed where the market requires it". Showing
  the page without a licence would break that requirement, and showing it with a lapsed
  licence would mislead. So the storefront fails closed. The alternative is to show the
  page with no licence block, which ADS-004's wording does not obviously allow.
- **A profile takedown hides the storefront.** No new moderated content type was added:
  the storefront is the organization's public profile page, and TRU-029's profile
  takedown already says the profile must not be shown. A separate storefront takedown
  would let a moderator hide one and not the other. That can be added if wanted.
- **A revision is a whole replacement, not a patch.** A field left out of a revision is
  absent from it. The moderator approves exactly what the public will see, never a merge
  of an old approval and a new edit.
- **The cooling-off period is 90 days**, chosen because the prompt gives no figure. It is
  one SQL function. Changing it is a new migration that replaces the function; the
  exclusion constraint reads `reserved_until`, which was stored when the slug was
  released, so slugs already released keep the period they were released under.
- **The organization that released a slug may take it back** inside the window. The
  cooling-off period protects the public from a slug being reassigned to someone else,
  not an organization from itself.
- **A closed organization keeps its slug.** Its storefront stops being public at once,
  because it is no longer active. The slug is not released, so no one else can take the
  name of a closed organization. If closures should free slugs, that is a product call.
- **Slugs refuse reserved route words and endorsing words** (`admin`, `support`,
  `verified`, `official` and others). Two words, `listings` and `storefronts`, are not on
  the list: the tenant-scoping lint rule refuses those string literals anywhere in a
  module, as table names. A slug cannot collide with a route, because storefronts live
  under `/storefronts/{slug}`.

## Not built in slice 1, and owed

- **No organization notice when a revision is approved or rejected.** The decision and
  its reason are on the revision, which the organization reads with
  `GET /organizations/{organizationId}/storefront`. A notice through the outbox can follow
  if wanted.
- **No seed data** for storefronts.
- **ADR-0008 says "Revisit before Phase 8"** (row-level security). Slice 1 adds no
  partner surface, and storefront reads go through the same tenant-scoped repository as
  every other organization-owned table. Revisit it before slice 4 (partners) adds the
  first outside reader. It is not decided here.
- **ADS-007 to ADS-030, PRT, ANL and ADM-012 to ADM-033** are not started.

## Slice 1 migration

`1797000000000-Storefronts`, in the timestamp block reserved for this session. It
creates five tables and their guards, and inserts the placeholder content standard. It was applied three ways:

- to a fresh database: every integration and e2e run rebuilds the schema from the
  migrations;
- to the development database after `pnpm db:migrate` and `pnpm db:seed`: reverted with
  `migration:revert`, then applied again;
- to a database left populated by the storefront e2e run (8 users, 2 organizations, a
  verification case with evidence, and a live storefront): reverted, which drops the
  storefront tables and leaves everything else, then applied again over the existing
  organizations. The placeholder standard was present after each.

`down()` drops the five tables and three functions in reverse order.

## Slice 1 recorded runs

All runs used this session's own databases (`pmtp_p8s1_test`, a scratch
`pmtp_p8s1_scratch`, Redis indexes 8 and 9), never the default test database.

| Run                                                                    | Result                       | Cause and fix                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Baseline `pnpm test:integration`, before any change                    | passed                       | —                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `pnpm verify` 1, after rebasing onto `f9e2397`                         | 1 integration failure in 981 | `tenant-scoping-tables.spec.ts`: the four storefront tables were in the lint list but had no scoping proof. Proofs and fixture rows were added. The failure is deterministic: the pre-fix spec, re-run on the fixed code, fails the same assertion (221 passed, 1 failed). It was not a flaky retry.                                                                                                                             |
| `pnpm verify` 2                                                        | 7 e2e failures in 313        | `identity-authorization.e2e-spec.ts`: the four public storefront reads were not on the allowlist of operations open without a session; added, each with its reason. `organization-authorization.e2e-spec.ts`: the storefront routes had no cross-organization case; the prefix was listed with the later phases, and `storefronts.e2e-spec.ts` now proves the denial on every storefront route, taken from the OpenAPI document. |
| `pnpm verify` 3                                                        | **passed**                   | unit 2,059 of 2,059; integration 997 of 997; e2e 314 of 314; realtime 6 of 6                                                                                                                                                                                                                                                                                                                                                     |
| `pnpm verify` 4, after rebasing onto `dbee56a` (#43, prompt docs only) | **passed**                   | unit 2,059 of 2,059; integration 997 of 997; e2e 314 of 314; realtime 6 of 6                                                                                                                                                                                                                                                                                                                                                     |

## Slice 2: advertising (ADS-008 to ADS-019), and FEE-013

Branch `feat/advertising-campaigns`, migration `1797100000000-Advertising`, module
`src/modules/advertising`. Built from section 18.2 of SRS-PMTP-001 (PDF pages 72 and
73), not from the phase prompt.

### Read this first: slice 2 before production

- **No campaign can start in production until `[GATE-PSP]`.** Advertising is billed
  after delivery, and nobody can pay a bill while `FEATURE_PAYMENTS` is off. So creating
  a campaign is refused `ADVERTISING_BILLING_OFF` (409) while it is off, which is the
  rule the product owner set for listing fees (FEE-017). This rule was made by analogy;
  it was not asked for.
- **Bills are debts, and collecting them is not built.** A bill posts
  `advertising_billed`, which raises the organization's receivable and earns platform
  revenue. Paying the receivable through the provider is behind `[GATE-PSP]`, like
  every other collection.
- **The rate card starts empty.** A platform administrator prices each slot, per
  currency and charge unit, with `POST /admin/ad-placement-rates`. An unpriced slot
  cannot be bought (`AD_PLACEMENT_NOT_PRICED`). No migration or seed sets a price.
- **`FEATURE_THIRD_PARTY_AD_TRACKING` is `[GATE-DPIA]` (ADS-019).**
  - It is off by default, and production refuses it at boot.
  - Nothing reads it: no ad network, tracker or pixel is built behind it.
  - Clearing the gate needs a completed privacy assessment and a lawful basis, then a
    build. Turning the flag on would do nothing.
- **Impressions are counted on `GET`.** A search or a promoted-listings read records an
  impression for each campaign it serves. That is a side effect on a safe method, chosen
  because the read is where the viewer sees the promotion. It is bounded: one per viewer,
  campaign and half hour, never for an automated client.
- **The measurement method is documented below, and it has limits** (ADS-015). It filters
  self-declared automated clients by user agent and deduplicates per viewer. It does not
  score fraud. A script that sends a browser's user agent is counted.

### The specification against the phase prompt

The PDF's ADS-008 to ADS-019 match the markdown rendering beside it, with one exception:
the markdown cuts ADS-019 off at "[GATE-", where the PDF reads "[GATE-DPIA]". Where the
prompt and the specification differ, the specification was built:

| ID      | Phase prompt                                                            | Specification                                                                                                                                                        | Built                                                                                                                       |
| ------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| ADS-009 | "a stated maximum per surface, not an open auction over the whole page" | "explicitly defined inventory slots ... with a stated maximum count per surface". It says nothing against an auction, which ADS-010 allows                           | Three defined slots, each with its maximum stated in `GET /ad-placements`                                                   |
| ADS-010 | absent                                                                  | "either a fixed-price slot or an auction, and the model in force shall be recorded on every delivered impression"                                                    | Fixed price only. Every delivery, impression or click, records its pricing model and unit price                             |
| ADS-011 | absent                                                                  | "Where an auction is used, its rules shall be documented, the clearing basis shall be stated, and the platform shall not bid against advertisers in its own auction" | No auction exists, and none can: refused by name in the use-case and by a CHECK in the database, so no clause has an object |
| ADS-012 | "Phase 4 already requires this of search; make the two agree"           | "labelled as promoted in the user interface and in the API response, in a way that is not dismissible or visually suppressed"                                        | One label, search's own `placement: "promoted"`, on every promoted result of every surface. No parameter removes it         |
| ADS-016 | "never another's spend or bid"                                          | "delivery, spend and engagement for their own campaigns only, and shall never see another advertiser's performance or bid"                                           | Each campaign's delivery status, spend, impressions, clicks and bills, shown to its own organization and to platform staff  |
| ADS-019 | "without a completed privacy assessment"                                | "without a completed privacy assessment and a lawful basis [GATE-DPIA]"                                                                                              | Nothing is embedded, and production refuses the switch at boot                                                              |

ADS-007 sits with the storefronts in section 18.1. It asks for agent profile pages within
a storefront, and no slice of the phase prompt names it. It is not built, and its row
reads `not-started`.

### ADS-014: the hard budget cap

**The guard is the database's, never the application's.** A delivery is one row in
`ad_deliveries`. Its `BEFORE INSERT` trigger, `pmtp_ad_deliveries_charge`, does all of
this in the inserting statement:

1. It locks, in this order:
   - the organization, `FOR KEY SHARE`;
   - the listing, `FOR KEY SHARE`;
   - the campaign, `FOR NO KEY UPDATE`.
2. It refuses a delivery when:
   - the campaign is not active (`ad_deliveries_campaign_active`);
   - the delivery falls outside the campaign's schedule (`ad_deliveries_within_schedule`);
   - the campaign does not target the slot;
   - the listing is not published, or its organization is not active
     (`ad_deliveries_listing_published`).
3. It prices the delivery from the campaign's own placement row. It refuses the delivery
   when what is left of the budget cannot pay for one more unit at that price
   (`ad_campaigns_spend_within_budget`). A traffic campaign's unit is a click, so once
   a click cannot be paid for, even its free impressions are refused.
4. It refuses a repeat impression or click (ADS-015).
5. It writes the price, the pricing model and the charge into the row, overwriting
   whatever the caller supplied.
6. It adds the charge to `ad_campaigns.spent_minor` in place.

Three more guards stand behind it:

- `ad_campaigns_spend_within_budget` is a CHECK: `0 <= spent_minor <= budget_minor`. It
  also refuses a budget cut below the spend.
- `ad_campaigns_guard` refuses spend written by anything but that trigger, and any
  lowering of the spend (`ad_campaigns_spend_by_delivery_only`).
- `ad_deliveries_guard` refuses any edit or deletion of a delivery
  (`ad_deliveries_append_only`).

So a campaign's spend always equals the sum of its deliveries' charges and never
exceeds its budget. Nothing reconciles afterwards, because nothing can overspend.

**Proof:** deliveries compete for the last of a budget, in rounds, through the
application and by raw SQL. The tests are in `test/integration/advertising-budget.spec.ts`
unless named otherwise.

| Test                                                                                                      | What competes                                                                                                                                                     | Result, every round                                                                                                                                             |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "stops concurrent impressions exactly at the cap, in rounds, each reading the budget with room left"      | 5 rounds. Each round: 25 concurrent serves through the application, every one handed the campaign while all its budget was left. Budget 1,050; impressions at 100 | 10 served and 15 refused; spend 1,000, equal to the charges; the campaign reports `budget_spent`                                                                |
| "spends a budget that divides exactly to the last minor unit, and not one more"                           | 16 concurrent serves; budget 1,000, impressions at 100                                                                                                            | 10 served; spend 1,000. Afterwards the campaign is no longer a candidate, and a stale candidate is refused by the database                                      |
| "stops raw inserts from separate connections at the cap, whoever writes"                                  | 3 rounds. Each round: 12 separate connections, each inserting by raw SQL in its own transaction. Budget 550                                                       | 5 committed; 7 refused `23514 ad_campaigns_spend_within_budget`; spend 500                                                                                      |
| "makes the second writer for the last unit wait, then refuses it when the first commits"                  | Forced interleaving: the first writer holds the last unit uncommitted, and the second is seen waiting in `pg_stat_activity`                                       | The second is refused when the first commits; spend 200 of 200                                                                                                  |
| "gives the last unit to the waiting writer when the first rolls back"                                     | The same interleaving, but the first writer rolls back                                                                                                            | The second commits; spend 200                                                                                                                                   |
| "makes a delivery wait behind a pause, then refuses it when the pause commits"                            | Forced interleaving: a pause holds the campaign's row uncommitted, and the delivery is seen waiting                                                               | The delivery is refused `ad_deliveries_campaign_active` once the pause commits; nothing is charged. Added after mutation M4a survived (below)                   |
| "charges a traffic campaign by the click, and stops its clicks at the cap"                                | 10 concurrent clicks on 10 impressions. Budget 1,000; clicks at 250                                                                                               | 4 counted; spend 1,000. Impressions are free, and none is served once a click cannot be paid for                                                                |
| "never lets a budget fall below the spend, with deliveries racing the change"                             | 5 rounds. Each round: a budget cut from 1,000 to 500, with 500 already spent, racing 5 deliveries                                                                 | Either the cut lands first and nothing more is charged, or it is refused `AD_BUDGET_BELOW_SPEND` and the deliveries are charged. Spend never exceeds the budget |
| "refuses spend written any way but by a delivery, and a budget below the spend, by raw SQL"               | `UPDATE` of the spend, up and down; a budget below the spend; editing or deleting a delivery                                                                      | Each refused by name                                                                                                                                            |
| `advertising.spec.ts`, "counts a viewer once however many of their requests arrive at once"               | 4 rounds. Each round: 8 concurrent serves for the same viewer                                                                                                     | One impression and one click token each round; 4 deliveries, spend 400                                                                                          |
| `advertising.spec.ts`, "bills while deliveries and clicks race it, with nothing billed twice or left out" | 3 billing runs, 6 clicks and 6 more serves at once                                                                                                                | Billed = charged = 3,000; nothing unbilled; no posting twice; receivable 3,000                                                                                  |

**A deadlock, found by these tests and fixed in the trigger.** The first trigger locked
the campaign first. A budget change takes the organization `FOR UPDATE`
(`lockOrganization`, the order every organization change uses) and then the campaign. A
racing delivery held the campaign, and its foreign key then asked for a key-share lock
on the organization, which conflicts with `FOR UPDATE`. Each waited on the other. The
trigger now takes the organization's key-share lock first, then the listing's, then the
campaign's, so a delivery and a change queue in one order. The race test has run in 5
rounds since then without a deadlock.

**A second race, found by mutation M4a and now proven.** With the campaign's row lock
removed, every test still passed. The in-place increment and the CHECK hold the cap on
their own. But without the lock, the trigger reads the campaign without waiting for a
pause, end or budget change in flight: a delivery read "active" and was charged once a
pause committed. The test "makes a delivery wait behind a pause, then refuses it when the
pause commits" now forces that interleaving, and the mutation table below is from a
second run that includes it.

### Guards removed in slice 2: what fails

Each mutation edits the migration once (`mutate.py` in the session's scratch directory
asserts that every text it replaces occurs exactly once). It then runs
`test/integration/advertising-budget.spec.ts` (9 tests) and
`test/integration/advertising.spec.ts` (25 tests) against a schema rebuilt from the edited
migration. Afterwards it restores the file, and checks the restore byte for byte against a
backup.

- Every restore matched.
- After the run, the migration's SHA-256 was
  `024a27b591f456e78f53a109e5b8f924952b794c5464e8bc5c5a5ee9b8824c14`, the same as before
  it.
- The unmutated baseline: 34 of 34 passed.

Two runs were made:

- The first ran 17 mutations against 32 tests.
  - M4a survived. That is the race described above, and the test written for it is in
    the second run.
  - M5a and M5b survived, as they do below.
- The second, recorded here, adds that test, a concurrent click test, and M6a and M6b.
  The first run's figures are in the session's scratch directory, not here, because the
  second supersedes them.

| Mutation | Removed                                                                                       | Fails   | Tests that fail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------- | --------------------------------------------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1       | the CHECK `ad_campaigns_spend_within_budget`                                                  | 2 of 34 | "never lets a budget fall below the spend, with deliveries racing the change"; "refuses spend written any way but by a delivery, and a budget below the spend, by raw SQL"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| M2       | the trigger's budget check (refuse a delivery the rest of the budget cannot pay for)          | 1 of 34 | "charges a traffic campaign by the click, and stops its clicks at the cap"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| M3       | both: the CHECK and the trigger’s budget check                                                | 7 of 34 | "stops concurrent impressions exactly at the cap, in rounds, each reading the budget with room left"; "spends a budget that divides exactly to the last minor unit, and not one more"; "stops raw inserts from separate connections at the cap, whoever writes"; "makes the second writer for the last unit wait, then refuses it when the first commits"; "charges a traffic campaign by the click, and stops its clicks at the cap"; "never lets a budget fall below the spend, with deliveries racing the change"; "refuses spend written any way but by a delivery, and a budget below the spend, by raw SQL"                                                                        |
| M4       | the campaign’s row lock, with the spend written from the stale read (`spent = read + charge`) | 8 of 34 | "stops concurrent impressions exactly at the cap, in rounds, each reading the budget with room left"; "spends a budget that divides exactly to the last minor unit, and not one more"; "stops raw inserts from separate connections at the cap, whoever writes"; "makes the second writer for the last unit wait, then refuses it when the first commits"; "makes a delivery wait behind a pause, then refuses it when the pause commits"; "charges a traffic campaign by the click, and stops its clicks at the cap"; "never lets a budget fall below the spend, with deliveries racing the change"; "bills while deliveries and clicks race it, with nothing billed twice or left out" |
| M4a      | the campaign’s row lock only; the in-place increment kept                                     | 1 of 34 | "makes a delivery wait behind a pause, then refuses it when the pause commits"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| M5       | impression deduplication: the trigger’s check and the unique index                            | 2 of 34 | "counts one impression per viewer per half hour, and shows a repeat viewer the same one, uncharged"; "counts a viewer once however many of their requests arrive at once, and shows each the one impression"                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| M5a      | the unique index `ad_deliveries_impression_once_per_window` only (made non-unique)            | 0 of 34 | Survives. The trigger’s check, made under the campaign’s row lock, refuses the repeat alone. M5 shows the pair is needed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| M5b      | the trigger’s impression check only                                                           | 0 of 34 | Survives. The unique index refuses the repeat alone, under the same constraint name. M5 shows the pair is needed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| M6       | click deduplication: the trigger’s check and the unique index                                 | 2 of 34 | "serves and counts nothing for an automated client, and a click from one counts for nothing"; "counts one click however many arrive at once on one token"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| M6a      | the unique index `ad_deliveries_one_click_per_impression` only (made non-unique)              | 0 of 34 | Survives. The trigger’s check, made under the campaign’s row lock, refuses the repeat alone. M6 shows the pair is needed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| M6b      | the trigger’s click check only                                                                | 0 of 34 | Survives. The unique index refuses the repeat alone, under the same constraint name. M6 shows the pair is needed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| M7       | the trigger’s schedule check (`ad_deliveries_within_schedule`)                                | 1 of 34 | "neither counts nor charges a click once its campaign is paused, ended or past its schedule, whatever token it carries"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| M8       | the trigger’s active-campaign check (`ad_deliveries_campaign_active`)                         | 2 of 34 | "neither counts nor charges a click once its campaign is paused, ended or past its schedule, whatever token it carries"; "makes a delivery wait behind a pause, then refuses it when the pause commits"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| M9       | the trigger’s published-listing check (`ad_deliveries_listing_published`), ADS-013’s floor    | 3 of 34 | "pauses when the listing lapses for an unpaid fee, before and after the lapse job, and resumes when it is paid and republished"; "pauses when the listing is taken down by moderation, or withdrawn by its organization"; "pauses while its organization is suspended, which the database enforces whatever a stale reader serves"                                                                                                                                                                                                                                                                                                                                                       |
| M10      | the deferred `ad_campaigns_placements_priced`                                                 | 1 of 34 | "records the pricing model and unit price on every delivery, and the database holds a campaign to the rate card (ADS-010)"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| M11      | the deferred `ad_campaign_bills_reconciled`                                                   | 1 of 34 | "refuses a bill that is not exactly its deliveries and its posting, and a delivery billed twice"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| M12      | the composite key `ad_campaign_placements_rate_terms`                                         | 1 of 34 | "records the pricing model and unit price on every delivery, and the database holds a campaign to the rate card (ADS-010)"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| M13      | the deliveries guard: append-only, billed once                                                | 3 of 34 | "records the pricing model and unit price on every delivery, and the database holds a campaign to the rate card (ADS-010)"; "refuses a bill that is not exactly its deliveries and its posting, and a delivery billed twice"; "refuses spend written any way but by a delivery, and a budget below the spend, by raw SQL"                                                                                                                                                                                                                                                                                                                                                                |
| M14      | the campaigns guard’s spend-by-delivery-only rule                                             | 1 of 34 | "refuses spend written any way but by a delivery, and a budget below the spend, by raw SQL"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

**The four survivors are two pairs, kept deliberately.** Impressions and clicks are each
deduplicated twice:

- the trigger checks for a repeat before it charges anything, under the campaign's row
  lock;
- a unique index refuses a repeat from any writer, whatever the trigger does.

Either one alone refuses the repeat under the same constraint name, so removing one
changes no outcome. Removing both, M5 and M6, is caught. The trigger's check keeps a
refused repeat from touching the campaign's row at all. The index does not depend on the
trigger or its lock order.

### ADS-008 to ADS-011: campaigns, slots and prices

| Claim                                                                                                                                                                                                                      | Proof                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A campaign carries its organization, objective (`reach` or `traffic`), one to three placements, a budget in minor units with its currency, a schedule (`startsAt`, `endsAt`), a pricing model and a state                  | `advertising.spec.ts` "carries its organization, objective, placements, budget, schedule, pricing model and state"; `advertising.e2e-spec.ts` (the full view over HTTP)                                                                             |
| Three defined slots, each with a stated maximum per surface: search, at most the configured share of the page (`SEARCH_PROMOTED_MAX_PERCENT`, 20%: 10 of a 50-result page); the homepage feature, 4; a locality feature, 3 | `GET /ad-placements`; `advertising.spec.ts` "lists the defined slots with their stated maxima", and "never serves more than a feature slot's stated maximum" (6 listings and 13 campaigns: 4 homepage, 3 locality results, one per listing)         |
| Prices come from the rate card, per slot, currency and charge unit, set by a platform administrator; a campaign keeps the price it was created under                                                                       | composite foreign key `ad_campaign_placements_rate_terms`; deferred `ad_campaigns_placements_priced`; `advertising.spec.ts` (raw refusals of both); `advertising.e2e-spec.ts` (only an administrator prices a slot; a past `effectiveFrom` refused) |
| Every delivery records its pricing model and unit price                                                                                                                                                                    | `advertising.spec.ts` "records the pricing model and unit price on every delivery"                                                                                                                                                                  |
| No auction: asked for by name, refused `AD_PRICING_MODEL_UNAVAILABLE`; written directly, refused by the CHECK `ad_campaigns_pricing_valid`                                                                                 | `advertising.spec.ts`, `advertising.e2e-spec.ts`                                                                                                                                                                                                    |
| An unpriced slot, another currency, a slot named twice, or a budget that cannot buy one unit at the dearest slot: refused                                                                                                  | `advertising.spec.ts` "refuses an auction by name, an unpriced slot, a slot named twice, and a budget that buys nothing at the dearest slot"                                                                                                        |
| Pause, resume and end; an ended campaign never changes again; the terms never change after creation; never deleted                                                                                                         | `ad_campaigns_guard`; `advertising.spec.ts` "pauses, resumes and ends" (by use-case and raw SQL)                                                                                                                                                    |

### ADS-012: one label, the one search already had

Phase 4 put a `placement` field on every search result and sold the platform's own
promoted slots (SEA-021, SEA-022). Campaigns use that mechanism; they do not add a second
one.

- Campaigns fill the same slots, under the same cap and with the same label. The
  platform's own promotions come first, and campaigns fill what is left.
- A promoted result never moves an organic one: organic order is identical with and
  without a campaign.
- The feature slots, `GET /promoted-listings`, return only promoted results, each
  labelled `placement: "promoted"`.
- No query parameter removes or renames the label. Every attempt is refused `422`,
  because the DTOs reject unknown fields. `advertising.e2e-spec.ts` "cannot be asked to
  leave out or rename the promoted label" tries:
  - `promoted=false`, `placement=organic`, `label=none`, `includePromoted=false` and
    `sponsored=0` on `/published-listings`;
  - five such variants on `/promoted-listings`.
- The user-interface half is the frontend's: a label that is not dismissible or visually
  suppressed. So the row reads `in-progress`, like SEA-021.

### ADS-013: only while the listing passes its publish gate

A campaign's delivery status is computed at each read from the publish gate's own
answer, `ListingDirectory.publicAmong`, the same call search uses. Nothing is stored and
no job pauses a campaign. Under that, the database refuses any delivery for a listing
that is not `published` or whose organization is not `active`
(`ad_deliveries_listing_published`), whoever writes it.

| Eligibility lost                           | Proof (`advertising.spec.ts`)                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **An unpaid listing fee**                  | The first fee is scheduled; the response window ends unpaid. From that instant, before any job runs, the campaign reports `listing_not_eligible` and nothing is served or spent. The lapse job withdraws the listing as `fee_lapsed`, and from then a raw insert is refused by the database. Once paid and republished, delivery resumes by itself |
| Moderation takedown                        | `listing_not_eligible`; nothing served, even to a stale candidate                                                                                                                                                                                                                                                                                  |
| Withdrawal by its organization             | the same                                                                                                                                                                                                                                                                                                                                           |
| Its organization suspended                 | Refused by the database at once, while the listing is still `published` and the campaign still a candidate. The listing leaves publication through the outbox (PROP-022). Reinstatement does not republish it, so delivery resumes only once it is republished                                                                                     |
| A draft, or another organization's listing | Refused when the campaign is created (`LISTING_STATE_INVALID`, `NOT_FOUND`)                                                                                                                                                                                                                                                                        |

One limit, recorded. Between an unpaid fee period's end and the lapse job's run, the
listing is still `published` in the database. Only the gate's live check stops
delivery in that window, which is how search and every other public surface work. The
database's own guard against an unpaid fee starts when the job withdraws the listing.
Putting the fee rules into the trigger would write a second copy of the publish gate,
which this phase was told not to do.

### ADS-015: how impressions and clicks are counted (the documented method)

- **Automated clients are filtered by user agent.**
  - A request with no `User-Agent`, an empty one, or one matching `BOT_USER_AGENT` in
    `advertising-rules.ts` is served no campaign, so no impression is recorded, and
    its clicks never count.
  - The list covers self-declared crawlers (`bot`, `crawl`, `spider` and named ones),
    link previewers, headless and automated browsers, uptime monitors, and HTTP
    libraries (curl, wget, python-requests, okhttp, Go, Java, axios, node-fetch,
    undici, superagent and others).
  - Limits:
    - A client that sends a real browser's user agent is counted.
    - There is no behavioural or fraud scoring.
    - `bot\b` can match a phone model name that ends in "bot". Such a visitor would
      see no promotions, which costs reach and never charges anyone.
- **Impressions are deduplicated per viewer.**
  - A viewer is a keyed digest: an HMAC over the UTC day, the client address and the
    user agent, cut to 32 hex characters. Its key is derived from the server secret
    for this one purpose.
  - The digest changes every day, so it links nothing across days, and it cannot be
    reversed without the key. Neither the address nor the user agent is stored.
  - One impression counts per campaign, per viewer, per 30-minute window
    (`ad_deliveries_impression_once_per_window`). A repeat request in the window is
    shown the same promotion with the same click token, uncharged.
- **Clicks are deduplicated per impression.**
  - A click names its impression through a signed token: the impression's id and a
    16-byte HMAC tag, base64url, one canonical spelling. The token names no campaign,
    price or advertiser.
  - One click counts per impression (`ad_deliveries_one_click_per_impression`).
  - A click counts only while its campaign could deliver: active, in schedule, and with
    budget for it. Otherwise the database refuses it.
- `POST /ad-clicks` takes no `Idempotency-Key`. The token is its own key, and the
  database counts it once.

| Claim                                                                           | Proof                                                                                                                                                           |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One impression per viewer per window, the repeat shown the same and uncharged   | `advertising.spec.ts` "counts one impression per viewer per half hour"; and concurrently, "counts a viewer once however many of their requests arrive at once"  |
| Nothing served or counted for an automated client; its click counts for nothing | `advertising.spec.ts` (no user agent, empty, Googlebot, curl, python-requests, bingbot, HeadlessChrome); `advertising.e2e-spec.ts`; `advertising-rules.spec.ts` |
| A click counts once, and not after a pause, an end or the schedule's end        | `advertising.spec.ts` "neither counts nor charges a click once its campaign is paused, ended or past its schedule", by use-case and raw SQL                     |
| A forged, altered, malformed or re-spelt token is refused                       | `advertising-rules.spec.ts`; `advertising.e2e-spec.ts` (a token with its last character changed: `422`)                                                         |
| No address or user agent is kept                                                | `advertising.spec.ts` "refuses a click token it did not issue, and keeps no address or user agent"                                                              |

**A defect found by the e2e and fixed.** Base64url carries 32 bytes in 43 characters,
so the last character holds two bits that decoding ignores. A token with its last
character changed to a neighbour decoded to the same bytes and verified. It named the
same impression, which counts one click, so nothing was double-counted or forged. It
was still a second spelling of a signed value. `verifyClickToken` now accepts only the
canonical spelling, and `advertising-rules.spec.ts` "accepts one spelling of a token
only" proves it.

### ADS-016: the advertiser sees its own campaigns only

`GET /organizations/{organizationId}/ad-campaigns`, `/{campaignId}` and
`/{campaignId}/bills` give each campaign's delivery status with every reason it is
stopped, its spend and remaining budget, its impressions and clicks, and its bills.

- They are shown to the organization's members and to platform staff, and to no one
  else.
- An outsider is told there is nothing there (`404`), whichever organization they
  name.
- There are no bids to see: prices are the public rate card.
- `advertising.spec.ts` "shows delivery, spend and engagement to its members and to
  staff, and nothing to anyone else".
- `advertising.e2e-spec.ts` "refuses another organization's administrator on every
  campaign route, by prefix, and writes nothing":
  - It takes every operation under `/organizations/{organizationId}/ad-campaigns` from
    the generated OpenAPI document, five today, so a route added later is covered
    without editing the test.
  - Another organization's administrator gets `404` on each, and an anonymous caller
    `401`.
  - A snapshot of campaigns, placements, deliveries, bills, advertising postings,
    audits and the campaign row is unchanged afterwards.
- `advertising.policies.spec.ts` covers the policy table.

### ADS-017: billing to the existing ledger

- The ledger is phase 7's, and no second one was built.
  - One account type was added: `organization_receivable`, owned by the organization,
    like `supplier_liability`.
  - One posting kind was added: `advertising_billed`.
  - `Ledger.post` writes the posting: balanced, append-only and idempotent, on the same
    guards as every fee posting.
- `AdvertisingBillingJob` bills only days that are over.
  - For each campaign, all unbilled charged deliveries from before today become one bill
    and one posting: the organization's receivable is debited, and platform revenue is
    credited.
  - It walks the campaigns by cursor and skips deliveries another run holds.
- `ad_campaign_bills_reconciled` checks at commit that a bill equals its deliveries and
  its posting. `ad_campaign_bills_posting_uniq` gives one bill per posting. A delivery's
  `bill_id` is written once.
- Proof, in `advertising.spec.ts`:
  - "bills each finished day's charges once": the same day bills nothing; the next day
    bills 700 for 7 deliveries, once; the ledger lines are receivable +700 and revenue
    −700.
  - "refuses a bill that is not exactly its deliveries and its posting, and a delivery
    billed twice": four refusals by raw SQL.
  - The billing race in the ADS-014 table.
  - `advertising-billing-off.spec.ts`: no campaign while collection is off.
- The basis differs from listing fees. A listing fee is recognised when paid, while
  advertising is recognised when billed, against a receivable, because it is billed
  after delivery and nothing has been paid yet. "The same immutable basis" is read as
  the same ledger and the same guards. A human may prefer cash recognition.

### ADS-018: targeting names places, never people

The only targeting is `localities`: up to 20 place names, letters only. Every other field
is refused. These names are refused as `AD_TARGETING_PROHIBITED` (422), and the refusal
names every field it found:

- **Protected attributes:** age and its ranges and groups, date or year of birth,
  gender, sex, gender identity, sexual orientation, race, ethnicity, colour,
  nationality, citizenship, immigration status, religion and belief, caste, tribe,
  disability, health and medical condition, pregnancy, marital and family status,
  children and household composition, political opinion, trade union membership,
  genetic and biometric data, criminal record, veteran status, source of income, social
  origin, language.
- **Inferred sensitive characteristics:** income and its bands, wealth, net worth, credit
  score and creditworthiness, financial status, debt, benefits, welfare, interests,
  affinity, segment, audience, lookalike, behaviour, browsing and search history,
  persona, life stage. Also any field starting `inferred`, `predicted`, `likely`,
  `estimated` or `modelled`, whatever follows.
- **An individual's precise location:** latitude, longitude and their short forms,
  coordinates, point, geo and geolocation, location, user, device and current location,
  GPS, near and near me, any radius, geofence, IP and IP address, any address,
  postcode, ZIP, and the digital address. Also any locality containing a digit, because
  a coordinate, a code or a house number is not a place's name.
- Field names are compared ignoring case and punctuation, so `date_of_birth`,
  `dateOfBirth` and `DATE-OF-BIRTH` are one name.
- Any other unknown field is refused `VALIDATION_FAILED`.
- The database has no column for anything about a person, and
  `ad_campaigns_targets_are_places` refuses a locality written directly with a digit.
- A homepage feature cannot be targeted, because the homepage names no locality.
- Proof:
  - `advertising-rules.spec.ts`;
  - `advertising.spec.ts` "refuses protected attributes, inferred characteristics and a
    person's location, naming every field" (9 fields, 9 findings), and "holds a
    coordinate out of the database";
  - `advertising.e2e-spec.ts`.

### ADS-019: no third-party ad network, tracker or pixel, `[GATE-DPIA]`

| Claim                                                                                                                                                                 | Proof                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `FEATURE_THIRD_PARTY_AD_TRACKING` is off by default, and production refuses it at boot                                                                                | `env.schema.spec.ts`                                                                 |
| Nothing reads the flag outside the configuration                                                                                                                      | `test/unit/advertising-boundaries.spec.ts`                                           |
| No ad-tech package is installed, directly or as a dependency of a dependency (474 packages in the lockfile)                                                           | `advertising-boundaries.spec.ts`                                                     |
| No tracker domain or loader (`fbq(`, `gtag(`, `dataLayer.push(` and others) appears in any API string, the OpenAPI document, Postman, the contracts or `.env.example` | `advertising-boundaries.spec.ts`, with positive and negative cases for both patterns |

### FEE-013: the custody scan reads everything a user can read

`pay-boundaries.spec.ts` now reads:

- the OpenAPI document and the contracts, as before;
- the Postman collection;
- every string in the API's source, through the TypeScript compiler, never a comment.
  That covers every notice, email, message and error the API can send, and every notice
  version a migration or the seed writes. The API has no text outside TypeScript.

The test proves it reads what it claims. Its strings include an email subject, a migrated
notice and a seed file, and the Postman collection is non-empty. A further test proves a
comment explaining why a word is avoided is not flagged, and the same word in a string
is.

**It does not read this repository's design documents:** `docs/`, the ADRs, the
specification, the prompts and the evidence files. They discuss custody wording in order
to rule it out, and no user reads them. This is the product owner's decision, given with
the instruction for this run, and recorded here.

**One reading recorded for the product owner.** FEE-013 says "the platform collects
listing fees only". CR-001 keeps subscription billing (ADS-023), and ADS-017 bills
advertising, so "only" cannot mean that no other platform revenue exists. It is read as
the rest of the sentence says: no custody, deposit-taking or lending. Advertising bills
are receivables, settled after the service, so the platform holds no advertiser's money.

PAY-001 stays `in-progress`. Its backend surfaces are scanned, and its text in the
frontend is the frontend's to prove.

### Decisions a human might have made differently (slice 2)

- **The fee standing rule's analogue for advertising:** no campaign while fee
  collection is off (`ADVERTISING_BILLING_OFF`). This mirrors FEE-017, so production has
  no advertising until `[GATE-PSP]`.
- **Postpaid, daily, accrual billing.** Prepaid credit would mean holding an
  advertiser's money, which PAY-001 and FEE-013 forbid.
- **No auction**, so ADS-011 has nothing to apply to. An auction would need its own
  design: rules, clearing basis and a proof that the platform never bids.
- **The budget must cover one unit at the dearest slot the campaign targets**, so no
  campaign is born unable to deliver anywhere it asked for.
- **Search's slot is shared, house promotions first.** The platform's own promotions
  keep their phase 4 priority, and campaigns fill what the cap leaves. A product owner
  may want campaigns first, or a separate share.
- **Order of campaigns.** There is no bid to rank by, because prices are fixed.
  - In search, campaigns fill the slots in the query's own order, as the platform's
    promotions do, so a promotion always matches the search. Where two campaigns
    promote one listing, the one that has spent the smallest share of its budget goes
    first.
  - A feature slot has no query, so its campaigns go least-spent share first.
- **A locality feature shows only campaigns targeting that locality.** Untargeted
  campaigns appear in search and on the homepage.
- **Impressions are counted on `GET`** (above).
- **The viewer digest and click keys are derived from `JWT_REFRESH_SECRET`**, with a
  purpose label, as identity's one-time tokens and search's cursors already are.
  Rotating that secret invalidates outstanding click tokens and restarts the day's
  deduplication. Both are harmless.

### Not built in slice 2, and owed

- Collecting advertising receivables, behind `[GATE-PSP]`.
- The promoted label in the user interface (ADS-012), the frontend's half.
- Fraud scoring beyond the user-agent filter (ADS-015's limits, above).
- An auction (ADS-010 allows one; none is planned).
- Notices to an advertiser when a campaign stops for budget, schedule or eligibility.
  The status and its reasons are on the campaign.
- One bill gathers a campaign's whole unbilled day in one transaction. The budget bounds
  it, but a very large campaign-day would want batching.
- ADS-007, agent profile pages within a storefront: not in any slice's scope.

### Slice 2 migration

`1797100000000-Advertising`, the first of the block reserved for slice 2. It:

- creates five tables (`ad_placement_rates`, `ad_campaigns`, `ad_campaign_placements`,
  `ad_campaign_bills` and `ad_deliveries`) and their guards;
- adds `organization_receivable` to the ledger's account types, with the organization
  owning it.

Every foreign key has an index. It was applied on the scratch database
`pmtp_p8s2_scratch`, four ways:

1. **Fresh.** All 34 migrations applied in order from an empty schema. Every integration
   and e2e run also rebuilds its schema this way.
2. **Populated, reverted.** The advertising e2e run populated the database: 8 users,
   2 organizations, a published listing, 3 rates, a campaign, its placement and a
   delivery.
   - `migration:revert` dropped the five advertising tables and restored the ledger's
     old constraints.
   - The users, organizations and listings were untouched.
3. **Populated, applied again.** The five tables are back, and every other row is as it
   was.
4. **Refused while a receivable exists.**
   - With an `organization_receivable` account on the books, `migration:revert` was
     refused by `ledger_accounts_owner_valid`.
   - The revert runs in one transaction, so nothing was dropped: the five tables and the
     migration's record remain.
   - `down()` is written to fail this way rather than strand a posting, because the
     ledger is never edited.

The seed (`pnpm db:seed`) writes two user accounts and no organization. A seeded
database was also reverted and re-applied, but it shows less than the e2e-populated one.
No seed data for advertising was added.

### Slice 2 recorded runs

All runs used this session's own databases: `pmtp_p8s2_test` and a scratch
`pmtp_p8s2_scratch`, with Redis index 7. None used the default test database.

| Run                                              | Result                                                   | Cause and fix                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------ | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `advertising-budget.spec.ts`, first runs         | a deadlock (`40P01`) in the budget-cut race              | Lock order, described under ADS-014. Fixed in the trigger, not the test                                                                                                                                                                                                                                                                                     |
| `advertising.spec.ts`, the suspension case       | expected delivery to resume on reinstatement; it did not | The test was wrong. Suspension withdraws the listing through the outbox (PROP-022), and reinstatement does not republish it. The test now proves the database's refusal before the listing reacts, and resumption only after republishing                                                                                                                   |
| `advertising.e2e-spec.ts`, first runs            | `422` on pricing a slot; `400` on several requests       | Test fixes. Signing a staff member in moves the test clock, so the administrator is now made first (a past `effectiveFrom` is refused, and now tested). Idempotency keys under 8 characters are refused                                                                                                                                                     |
| `advertising.e2e-spec.ts`, the forged-click case | a token with its last character changed was accepted     | A defect, fixed in `verifyClickToken` (ADS-015 above), with a unit test                                                                                                                                                                                                                                                                                     |
| Mutation run 1                                   | 17 mutations, 32 tests; M4a, M5a and M5b survive         | M4a exposed the pause race. A test now forces it, and another races clicks on one token                                                                                                                                                                                                                                                                     |
| Mutation run 2, recorded above                   | 19 mutations, 34 tests; M5a, M5b, M6a and M6b survive    | Two pairs of guards, each half enough alone. Every restore byte for byte                                                                                                                                                                                                                                                                                    |
| Migration, four ways                             | as recorded above                                        | —                                                                                                                                                                                                                                                                                                                                                           |
| `pnpm docs:api`, after formatting                | the OpenAPI document and Postman collection unchanged    | —                                                                                                                                                                                                                                                                                                                                                           |
| `pnpm verify` 1                                  | stopped at the format check                              | Two causes. First, this evidence file, appended after the formatting pass: formatted. Second, three untracked files under `docs/testing/postman/` that this run did not write and did not touch. They are not in the commit, so CI's clean checkout does not see them. The remaining steps were then run here: lint, typecheck, build, and every test suite |
| lint, typecheck, build, `pnpm test:all`          | **passed**                                               | unit 2,147 of 2,147; integration 1,077 of 1,077; e2e 321 of 321; realtime 6 of 6. The format check passes on every file in the commit                                                                                                                                                                                                                       |
