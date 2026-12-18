# Phase 8 evidence: storefronts, advertising, subscriptions, partners, referrals, analytics

Requirements: ADS-001 to ADS-030, PRT-001 to PRT-031, ANL-001 to ANL-025, ADM-012 to
ADM-033. Invariants: INV-E1 to INV-E6.

**Built: every slice of the phase prompt.** They are:

- slice 1, storefronts (ADS-001 to ADS-006);
- slice 2, advertising (ADS-008 to ADS-019);
- slice 3, subscriptions (ADS-020 to ADS-026, ORG-027);
- slice 4, partners and the feed (PRT-001 to PRT-014, PRT-023 to PRT-031);
- slice 5, referrals and analytics (PRT-015 to PRT-022, ANL-001 to ANL-025).

Slice 4 closed INV-E1 to INV-E4 and INV-D4, and slice 5 closed INV-E6. INV-E5 stays in
progress for the admin interface, which is outside this repository. ADS-014, the budget
cap, and slice 3's billing guards are held to the invariants' standard all the same.

**The phase closed on 2026-12-15, with items left open.** The
[close against the specification](#phase-8-closed-against-the-specification-on-2026-12-15)
states, for every ADS, PRT and ANL row, whether it is built and proven, withdrawn, not
built or built in part, and what each open row waits for. The same pull request built
the product owner's three subscription rules of that date:
[phase 8's close](#phase-8s-close-three-subscription-rules-2026-12-15). Two later rounds
of answers that day are at the end:
[the follow-ups](#follow-ups-to-the-close-later-on-2026-12-15) and
[the carry rule](#the-carry-rule-later-still-on-2026-12-15).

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
- **Slice 3, subscriptions: merged** as pull request #52, squash commit `f49a2ac`, after all
  five CI checks passed on the second run. The first was cancelled by the `Tests` job's
  25-minute limit, in its last step, with every test that had run passing: its runner was
  about 1.4 times slower than slice 2's. The limit is now 40 minutes, with the reason in
  `ci.yml`. Migration `1797200000000-Subscriptions`. Built from
  ADS-020 to ADS-026 and ORG-027 as CR-001 amends them; ORG-028 is withdrawn. The
  [slice 3 section](#slice-3-subscriptions-ads-020-to-ads-026-org-027) holds the evidence.
  - A subscription grants four named capabilities and never a number of listings. Three
    proofs show that no subscription change touches a listing, its fee, who may see it
    or what search finds.
  - The mutation run removed 37 guards one at a time, and six survived it:
    - S31 and S37 were guards no test reached directly. Each now has a direct test,
      and a second run of the survivors shows both caught.
    - S12 and S13 are a deliberate pair, each enough alone; removing both (S14) is
      caught. S22 and S23 sit behind the period guard, which refuses the same rows
      first.
  - A new race sends six invitations at the last staff seat, in rounds: one is sent.
- **Slice 4, partners, the feed and no channel sync: merged** as pull request #53, squash
  commit `7d70fb3`, after all five CI checks passed. The `Tests` job took 28 minutes 20
  seconds, within its 40-minute limit. Migration `1797300000000-Partners`. The
  [slice 4 section](#slice-4-partners-the-feed-and-no-channel-sync-prt-001-to-prt-014-prt-023-to-prt-031-inv-e1-to-inv-e5)
  holds the evidence.
  - ADR-0008 was revisited first, before any partner code. Row-level security stays
    deferred, and a database role for partner reads is owed before the first production
    partner credential.
  - INV-E1's tests add a column, an entity property and a view field, and none reaches
    a partner.
  - The first test run found one design gap: the profile was refused once the daily
    volume was read. It is no longer metered.
  - The mutation run removed 31 guards and rules one at a time. Four database guards
    survived, because no test wrote past them directly. Each now has a direct test, and
    the second run caught all four.
  - The full local run passed: lint, typecheck, build, and 3,755 tests over unit,
    integration, e2e and realtime.
- **Slice 5, referrals and analytics: built and proven locally; pull request open** on
  `feat/referrals-analytics`, migration `1797400000000-ReferralsAndAnalytics`. This is the
  run's last slice. Its CI run and merge are recorded in the pull request and the run's
  final report, not by a later commit here. The
  [slice 5 section](#slice-5-referrals-and-analytics-prt-015-to-prt-022-inv-e6-anl-001-to-anl-025)
  holds the evidence.
  - INV-E6 is the database's. Both race tests fail with `referral_attributions_once`
    dropped, and pass with the use-case's own look removed.
  - The first test runs found four faults, all in the tests:
    - two read the clock before a staff sign-in moved it;
    - a helper's default parameter sent "no user agent" as a browser;
    - one asked for a conversion the platform forbids, an agency's agent enquiring about
      its own listing. Self-referral at the conversion is now proven on a path that can
      happen.
  - Planning the mutation run found nine constraints that no test named, and two tests
    that could not catch what they claimed. Seven constraints now have direct tests. The
    other two sit behind the trigger, which refuses the same rows first. The two tests
    now cover an administrator of two organizations and one fee kind in two currencies.
  - The mutation run removed 51 guards and rules, then one more:
    - three survived by design;
    - one survived as a gap, a staff member claiming a visitor's arrival. It now has a
      test, and the second run caught it and the rule's other half.
  - The full local run passed: lint, typecheck, build, and 3,874 tests over unit,
    integration, e2e and realtime.
  - CI's first run failed one check, the secret scan; Tests and the other three checks
    passed. gitleaks' generic rule took the new `REFERRAL_SIGNING_SECRET` placeholder in
    `.env.example` for a key, because it held digits. The placeholder now follows the
    wording of the access-token and MFA placeholders, and the scanner's configuration is
    unchanged. The commit was amended, because the scan reads every commit of a pull
    request.

Every ADS row is judged against SRS-PMTP-001's statement, read from the PDF. Slice 1's
rows were reconstructed from the phase prompt until the reconciliation of 2026-12-14
corrected them. Slice 2's were written from the PDF from the start. Where the phase
prompt and the specification differ, the specification was followed, and the slice's
section lists each difference.

## The product owner's answers of 2026-12-15

The slices put eight questions to the product owner, and the answers came on 2026-12-15.
Seven bear on ADR-0010 and are recorded in its "Settled after acceptance". The eighth, the
search slot, does not, and is recorded here in full.

| Question                                                            | Raised in      | Answer                                                                                                                                                                                                                  | Recorded in                                             |
| ------------------------------------------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| ANL-011's booking-money figures                                     | slice 5        | Commission and host earnings are withdrawn as guest money. Gross booking value stays, renamed the value of stays reserved, and is never summed into platform revenue, which comes from the ledger alone                 | ADR-0010                                                |
| PRT-021's commission                                                | slice 5        | Deferred, not withdrawn. `earnedCommission` stays `null`. If a commission is ever built, its basis is the listing-fee revenue of the organizations a partner referred, never reservations. Paying it needs `[GATE-PSP]` | ADR-0010                                                |
| FEE-013's reading of "listing fees only"                            | slice 2        | Accepted: no custody, no deposit-taking and no lending. Subscription and advertising revenue stand                                                                                                                      | ADR-0010                                                |
| Advertising and subscriptions refused while fee collection is off   | slices 2 and 3 | Confirmed. Nothing changes                                                                                                                                                                                              | ADR-0010                                                |
| The order of search's promoted slot                                 | slice 2        | As built. See below                                                                                                                                                                                                     | here                                                    |
| Should an upgrade take effect at once?                              | slice 3        | Yes. A fresh monthly period starts, invoiced at the new price, with no proration and no refund of the old period's remainder, as for listing fees                                                                       | ADR-0010; built in the pull request that closes phase 8 |
| Should a lost dispute end a subscription's period?                  | slice 3        | Yes, as FEE-019 ends a listing fee's: the payment is reversed and the period's ending recorded beside it, with the entitlements ending with the period                                                                  | ADR-0010; built in the pull request that closes phase 8 |
| Switching payments off with subscriptions live would lapse them all | slice 3        | Dunning pauses while fee collection is off. The clock resumes without resetting, and a subscription already past day 14 is not revived                                                                                  | ADR-0010; built in the pull request that closes phase 8 |

**The search slot stays as built.** Decided by the product owner on 2026-12-15, answering
slice 2's question. The platform's own promotions take search's promoted slot first, and
campaigns fill what remains, all under `SEARCH_PROMOTED_MAX_PERCENT`. Slice 2's decision 5
stands unchanged.

## Read this first: what a human should know before this reaches production

This list is slice 1's. Each later slice has its own, at the head of its section:
[slice 2](#read-this-first-slice-2-before-production),
[slice 3](#read-this-first-slice-3-before-production),
[slice 4](#read-this-first-slice-4-before-production),
[slice 5](#read-this-first-slice-5-before-production) and
[the close](#read-this-first-the-three-rules-before-production).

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

## Slice 3: subscriptions (ADS-020 to ADS-026, ORG-027)

Branch `feat/subscriptions-entitlements`, migration `1797200000000-Subscriptions`, in the
fees module (`src/modules/fees/application/subscriptions/`), beside the listing fee, so
that one finance queue and one reconciliation read both. Built from section 18.3 of
SRS-PMTP-001 (PDF page 73) as CR-001 amends ADS-020 to ADS-024 and ORG-027, not from the
phase prompt. ORG-028 is withdrawn by CR-001.

### Read this first: slice 3 before production

- **Nobody can subscribe in production until `[GATE-PSP]`.**
  - A subscription is billed through the payment provider, so subscribing, changing plan
    and paying are refused `SUBSCRIPTION_BILLING_OFF` (409) while `FEATURE_PAYMENTS` is
    off. This mirrors FEE-017; it was not asked for.
  - Platform administrators can still publish plans, so the catalogue can be ready before
    the gate clears.
  - Cancelling is always allowed.
- **Advertising now needs a subscription that grants the slot.**
  - The baseline, which every organization holds without a subscription, grants no
    promoted placement. So a campaign is created, resumed and delivered only for a slot
    the organization's plan grants (ADS-020, ADS-021).
  - Production has no advertising until `[GATE-PSP]` anyway (`ADVERTISING_BILLING_OFF`,
    slice 2), so this changes nothing in production today. It changes the order once the
    gate clears: subscribe first, then advertise.
  - To reverse it, change two places together: `OrganizationEntitlements.baseline()` and
    the delivery query in `ad-delivery.ts`. That query reads the database function, which
    returns no row for the baseline.
- **`SUBSCRIPTION_BASELINE_STAFF_SEATS` is unset, so seats are unlimited, as before.**
  - Setting it limits organizations that hold no subscription granting more.
  - Nobody already a member is ever removed. Lowered seats stop new invitations, and the
    acceptance of an open invitation, until the organization is back within them.
- _Superseded on 2026-12-15 for upgrades, which now take effect at once, still without
  proration: see [phase 8's close](#phase-8s-close-three-subscription-rules-2026-12-15)._
  **A plan change takes effect from the next month, in both directions.** There is no
  immediate upgrade and no proration. An organization that upgrades mid-month waits for
  the new month for its extra seats or slots. A product owner may want upgrades at once.
- _Superseded on 2026-12-15: the dunning clock now stops while fee collection is off,
  so this no longer happens. See [phase 8's close](#phase-8s-close-three-subscription-rules-2026-12-15)._
  **Switching payments off while subscriptions are live would end them all.** Renewals
  could not be paid, so each subscription would lapse 14 days after its cover ends. This
  is FEE-017's corner again: switch `FEATURE_PAYMENTS` off only with no live
  subscription.
- _Superseded on 2026-12-15: a lost dispute is now a chargeback, in FEE-019's shape.
  See [phase 8's close](#phase-8s-close-three-subscription-rules-2026-12-15)._
  **A lost dispute on a subscription payment reverses nothing.**
  - It goes to the finance queue as `subscription_dispute`, and the months it paid for
    stand.
  - The product owner's chargeback rule, FEE-019, is for listing fees. It was not
    extended to subscriptions by analogy, because ending a subscription early on a
    chargeback is a commercial decision.
- **Plan terms are whatever the platform administrator publishes.**
  - Every version carries its own terms, 20 to 20,000 characters. Subscribing accepts
    them, naming the version.
  - Nothing screens the terms, and no counsel has reviewed any. Unlike the offer
    wording, there is no placeholder for production to refuse.
- **LEG-022 is `[GATE-LEGAL]` and not built.** Where the market gives a subscriber a
  cooling-off right, the platform must honour it. Today cancellation ends a subscription
  at the end of its cover, with no refund. A cooling-off refund needs counsel's answer,
  and `[GATE-PSP]` to pay it back.

### The specification against the phase prompt

- **The prompt asks for ADS-020 to ADS-024 to be rewritten and marked `[DERIVED]`.**
  CR-001 has since amended them formally (baseline 1.1). So the matrix keeps the PDF's
  statements, states CR-001's amendment beside each, and marks nothing `[DERIVED]`.
- **The prompt's section 3 leaves out ADS-025 and ADS-026.** Both are in the
  specification and both are built:
  - cancellation at the end of the paid period, with the terms shown before purchase;
  - trials and promotions as plan versions with an end date.
- **ADS-022's statement pauses "supply above the new quota".** The quota is withdrawn by
  CR-001, so the clause has nothing to apply to. Built as CR-001 and the prompt's
  re-pointed bullet read it:
  - capability lost at a lower tier is switched off, with an explanation and a route to
    restore;
  - no listing is touched.
- **ADS-020's statement lists "listing quota, storefront tier, advertising access, feed
  access and staff seats".**
  - The listing quota is withdrawn.
  - Advertising access is built as promoted placements.
  - Feed access and staff seats are built.
  - Storefront tier is not built. Slice 1 built one storefront, with no tiers.
  - CR-001's amended ORG-027 also names analytics depth, which is built, and advertising
    credits, which are not.
- **ADS-024's statement starts from "a failed recurring charge".**
  - Nothing here charges a stored card. Each month is an invoice that the organization
    pays through the provider's checkout, as listing fees are.
  - So a failed charge is read as a month's invoice unpaid when the month begins. A
    failed sandbox payment leaves the invoice unpaid, and so takes the same path.
  - Storing a payment method needs a provider, behind `[GATE-PSP]`.
- **LEG-022 names subscriptions.** The prompt does not. It is recorded above.

### What a subscription grants (ADS-020, ORG-027)

- **Four named entitlements, a closed set** (`Entitlements` in the contracts):
  - `promotedPlacements`: the slots the organization's campaigns may deliver in;
  - `analyticsDepth`: `basic` or `advanced`, for slice 5;
  - `feedAccess`: whether its listings may be offered in partner feeds, for slice 4;
  - `staffSeats`: members plus open invitations, or null for unlimited.
- **Nothing counts, allows or meters listings.** Three tests check this:
  - "grants four named capabilities…" reads every column of the seven subscription
    tables. None names a listing, quota, allowance, overage or limit.
  - The publish request has no field for a listing count. The e2e sends `listingQuota`
    and `includedListings`, and each is refused 422 as an unknown field.
  - The supply proof below.
- **Without a subscription in force, the baseline applies:** no promoted placement,
  basic analytics, no feed, and the operator's seats. A subscription never holds fewer
  seats than the baseline.
- **Feed access and analytics depth gate nothing yet.** Their consumers are slices 4
  and 5. Until those are built, ADS-020 and ORG-027 are in progress for this reason too.

### ADS-021: read on every request, checked in the use-case

- **One reader.** `pmtp_organization_entitlements(organization, at)` decides what an
  organization holds at an instant, from its paid months, its trial and the clock.
  - Nothing is cached, and no job's progress changes the answer.
  - `OrganizationEntitlements.of` is the only caller in TypeScript.
- **Where it is read:**
  - creating a campaign, and resuming one (the use-cases);
  - choosing campaigns to deliver (the candidate query, in the same SQL statement);
  - counting a click;
  - inviting a member, and accepting an invitation, under the organization's row lock.
- **The proof**, in "writes each step once, on days 0, 3 and 7…":
  - At `2027-06-16T23:59:59.999Z` the organization is still entitled, standing
    `dunning`, `entitledUntil` `2027-06-17T00:00:00.000Z`.
  - One millisecond later it holds the baseline, with no job run. The campaign stops
    `placement_not_entitled`, and search promotes nothing.
  - The view's standing reads `none` before the billing job has lapsed anything.
  - A downgrade shows the same thing at the start of its month ("a downgrade switches
    capability off…").

### ADS-022: a downgrade deletes nothing and touches no listing

- **Campaigns.** Across a downgrade, every campaign row is unchanged.
  - Delivery stops with the reason `placement_not_entitled`. The contract documents it:
    nothing about the campaign is changed, and it delivers again by itself once a plan
    that includes the slot is in force.
  - Resuming, or creating a campaign, is refused `ENTITLEMENT_REQUIRED`. Each detail
    names the entitlement and the route: "To restore: GET /subscription-plans, then POST
    or PATCH /organizations/{id}/subscription."
  - An upgrade in the following month restores delivery without anyone acting.
- **Staff seats** (`subscription-seats.spec.ts`, booted with a baseline of two seats).
  - After a downgrade, every member stays.
  - A new invitation is refused with "5 of 2 seats in use", plus the route. Accepting an
    open invitation is refused with "4 of 2 seats in use", and the invitation stays open.
  - A snapshot of memberships and invitations is the same before and after.
  - After the subscription lapses, members still stay and invitations are still refused.
  - An upgrade restores both.

### The supply line: no subscription change touches a listing

The user's instruction named this the line most likely to be got wrong. The proof is in
`subscriptions.spec.ts`, under "supply is the publish gate's and the listing fee's
alone", in three parts.

1. **Behaviour, before and after every transition.**
   - One snapshot holds:
     - every row of twelve supply tables (listings, publications, revisions, reviews,
       the six listing-fee tables, search documents and search promotions);
     - `ListingDirectory.publicAmong` for every listing;
     - what a public search finds.
   - It is taken before and after each subscription transition, with the outbox
     delivered so each transition's notices are written. The two must be equal.
   - The transitions are:
     - subscribe, then pay the first month;
     - schedule a downgrade;
     - the job invoices the renewal;
     - the downgrade's month begins unpaid;
     - each of the three dunning steps;
     - the sequence completes and the entitlements end by the clock;
     - the job lapses the subscription;
     - the listing fee lapse job runs;
     - subscribe and cancel while pending;
     - subscribe and never pay.
   - A second organization, which never subscribes, lists too. Both listings are
     published, public and found at the start and at the end.
2. **The other direction.** "A subscription granting everything does not keep a listing
   whose fee lapsed":
   - an organization subscribed to every entitlement leaves its listing fee unpaid;
   - the listing is withdrawn `fee_lapsed` all the same;
   - every subscription table is unchanged by that lapse.
3. **Structure.** "Nothing that decides a listing's visibility reads a subscription":
   - no source file in the listings, search or properties modules mentions
     subscriptions or entitlements;
   - nor do the fee files for the gate, invoices, payments, schedule and standing;
   - the database functions that do are exactly the eight subscription functions, and no
     trigger on a supply table calls one.

### ADS-023: recurring, once per month, posted, invoiced

- **Each month is a UTC calendar month.** It is invoiced seven days before it begins, and
  is due on its first day.
- **The billing job.** `SubscriptionBillingJob` walks every open subscription by cursor.
  Under each subscription's row lock it invoices, writes each dunning step that is due,
  and ends what has ended. A late run changes when records are written, never what
  anyone holds.
- **One invoice per month, held by the database** (`subscription_invoices`):
  - `subscription_invoices_one_per_period` and `subscription_invoices_one_open`, partial
    unique indexes;
  - a guard that locks the subscription, with these checks:
    - `_next_period`: a month starts where the cover ends;
    - `_subscription_matches`;
    - `_subscription_renews`: not for a cancelled subscription;
    - `_figures_fixed`;
    - `_settled_once`: born `issued`, settled once.
  - the composite foreign key `subscription_invoices_price_from_version`, which takes the
    fee from the plan version;
  - the deferred `subscription_invoices_paid_settled`: a paid invoice grants its month
    and posts `subscription_paid`, by its total, in the transaction that pays it, or the
    transaction fails at commit.
- **Paid only by a verified provider event.**
  - The event comes through phase 7's `PaymentEventRouter`, and is applied once
    (`subscription_payment_events_once`, append-only).
  - It posts `subscription_paid` to phase 7's ledger through `Ledger.post`: provider
    clearing up, platform revenue earned. There is no second ledger.
- **Concurrency, in rounds:**
  - "invoices each next month seven days ahead, once, however many runs meet": three
    concurrent job runs, three rounds, one invoice per month;
  - "pays an invoice once when six distinct payments of it arrive at once": three
    rounds. One payment, one month and one posting each time; the other five go to
    finance as `invoice_already_paid`.
- **Reconciliation.**
  - The provider's settlement report is compared with listing-fee and subscription
    payments together, so a subscription payment does not read as unknown money.
  - A lost dispute on a subscription payment is matched and queued as
    `subscription_dispute`, with no listing-fee dispute row ("matches a subscription
    payment in the provider's settlement…").

### ADS-024: the dunning sequence

- **The sequence is documented in the contracts** (`DUNNING_SCHEDULE`,
  `SUBSCRIPTION_DUNNING_DAYS`, `SubscriptionDunningView`) and in every notice. It counts
  from the first day the cover does not reach:
  - day 0: `overdue`;
  - day 3: `reminder`;
  - day 7: `final_notice`, naming the day the entitlements end;
  - day 14: the sequence completes, and the entitlements end that day, on the next
    request.
- **Each step is written once per invoice** (`subscription_dunning_notices_once`,
  append-only), with the day it was due. _Since 2026-12-15, once per month, across
  invoices that replaced one another, and on a clock that stops while fee collection is
  off._ A late run writes the step's own day, not the
  day the job ran.
- **Entitlement lasts until the sequence completes, and no longer:**
  - kept at `2027-06-16T23:59:59.999Z`;
  - gone at `2027-06-17T00:00:00Z`, before any job runs.
  - The job then lapses the subscription and voids the invoice as `lapsed`. The notice
    says "Listings are not affected." and carries the route to restore.
- **A payment within the sequence keeps everything.** A payment after it pays nothing.
  - Paying first, the job first, or three of each at once all give the same result.
  - The invoice is void, the subscription lapsed, there is no new month and no posting.
  - The payment goes to finance as `invoice_void`.
- **A first invoice never paid** ends the subscription `never_paid` at day 14, having
  granted nothing.

### ADS-025: cancellation at the end of the paid period, and the terms before purchase

- **Cancelling** (`cancelAtPeriodEnd: true`):
  - It ends the subscription when its cover ends. There is no dunning and no grace.
  - Nothing is refunded. `partialPeriodRefund` is `false` on every version, and no
    refund path exists.
  - An unpaid invoice for a month not yet covered is voided `cancelled`.
  - A pending subscription ends at once.
  - Undoing works while the cover lasts. At the cover's end the undo is refused, and the
    job ends the subscription `cancelled`.
- **The terms before purchase:**
  - every version's terms are in the public catalogue (`GET /subscription-plans`);
  - subscribing names the version whose terms were shown, and must carry
    `acceptTerms: true`, or it is refused 422;
  - the acceptance time is stored with the subscription.
  - Showing the terms is the frontend's half, so ADS-025 stays in progress for it.

### ADS-026: trials and promotions end by themselves

- **A promotion is a plan version with `endsAt`.**
  - It can follow only a standard version of its plan
    (`subscription_plan_versions_promotion_follows_standard`).
  - Once it ends, a subscriber's next month is billed at the plan's newest standard
    version, with nobody acting ("ends a promotion by itself").
  - Standard versions are grandfathered: a subscriber stays on the version subscribed
    to until the subscriber changes plan.
- **A trial is a property of a plan version** (`trialDays`, 0 to 90).
  - It is granted once per organization per plan
    (`organization_subscriptions_one_trial_per_plan`).
  - It is recorded as a trial period with an end date (`subscription_periods`, kind
    `trial`).
  - Its first invoice comes seven days before it ends, and after that the ordinary
    sequence runs.
  - **Recorded reading:** the statement says a trial is modelled "as a plan version with
    an end date". Here the version carries the trial's length, and each subscription's
    trial has its own end date. A reviewer who reads the clause as requiring a separate
    trial version would mark this row in progress.

### Who may see and change a subscription

The rules are in `subscription.policies.ts`:

- Platform administrators create plans and publish versions, in person, freshly
  re-authenticated (`SubscriptionPlanManage` joins `STEP_UP_ACTIONS`).
- An organization's administrators subscribe, cancel and change plan, in person.
- Its administrators and finance members pay.
- Its members, and platform administrators, finance operators and support agents, read
  it.
- Anyone else gets 404 on the organization's routes.

The proof:

- The integration test "lets members and subscription staff read; only an
  administrator, in person, changes it…" ends with a database snapshot, unchanged by
  every refused call.
- The e2e drives its denial test off the generated OpenAPI document, so a subscription
  route added later is covered.
  - Its seven organization routes give a rival organization 404, an anonymous caller
    401, and a plain member 403 on everything but reading.
  - The two administration routes give a listing owner, an agent and a member 403.
  - A snapshot shows that nothing was written.

### Guards removed in slice 3: what fails

Each mutation edits the migration once. The script asserts that every text it replaces
occurs exactly once. It then runs `test/integration/subscriptions.spec.ts` (24 tests)
against a schema rebuilt from the edited migration, restores the file, and checks the
restore byte for byte against a backup.

- Every restore matched, in both runs.
- After both runs, the migration's SHA-256 was
  `f80d1d50ee886caea4de73a6ca0cd745295af99623a2c8555414da19b46cec6f`, the same as before
  them.
- The unmutated spec: 24 of 24 passed, before and after the strengthening below.
- **Two runs.**
  - The first removed 37 guards, one at a time, and six survived it.
  - Two of the six, S31 and S37, were guards no test reached directly. Each was given a
    direct test, and the second run re-ran the six survivors against the strengthened
    spec. S31 and S37 were caught; the other four survive as the table explains.
  - The spec was strengthened in two more ways after the first run:
    - the structural supply check now fails on a missing file instead of skipping it;
    - the reconciliation test snapshots the supply tables around a lost subscription
      dispute.
  - The strengthening only adds assertions, so a mutation caught in the first run is
    caught by the strengthened spec too.

| Mutation | Removed                                                                               | Fails                 | Tests that fail                                                                                                                                                                                                                                                                                                                                                                                               |
| -------- | ------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1       | Plan versions: drop the numbering check (_in_order)                                   | 1 of 24               | "shows each version’s terms before purchase, never changes a published one, and puts a promotion after a standard version"                                                                                                                                                                                                                                                                                    |
| S2       | Plan versions: drop the promotion-follows-standard check                              | 1 of 24               | "shows each version’s terms before purchase, never changes a published one, and puts a promotion after a standard version"                                                                                                                                                                                                                                                                                    |
| S3       | Plan versions: drop immutability (UPDATE and DELETE allowed)                          | 1 of 24               | "shows each version’s terms before purchase, never changes a published one, and puts a promotion after a standard version"                                                                                                                                                                                                                                                                                    |
| S4       | Plans: drop the immutability trigger                                                  | 1 of 24               | "shows each version’s terms before purchase, never changes a published one, and puts a promotion after a standard version"                                                                                                                                                                                                                                                                                    |
| S5       | Subscriptions: _one_live made non-unique                                              | 1 of 24               | "applies the same verified event once, and the same Idempotency-Key returns the same subscription"                                                                                                                                                                                                                                                                                                            |
| S6       | Subscriptions: _one_trial_per_plan made non-unique                                    | 1 of 24               | "starts a trial live at once, once per plan; its first invoice comes seven days before it ends (ADS-026)"                                                                                                                                                                                                                                                                                                     |
| S7       | Subscriptions: drop _subscribe_once                                                   | 1 of 24               | "starts one subscription when six requests race under different keys, in rounds"                                                                                                                                                                                                                                                                                                                              |
| S8       | Subscriptions guard: drop the insert rule (pending, or live in a trial)               | 1 of 24               | "refuses at commit a paid invoice without its month or without its posting, and a live subscription with no period"                                                                                                                                                                                                                                                                                           |
| S9       | Subscriptions guard: drop who-and-when immutability                                   | 1 of 24               | "refuses at commit a paid invoice without its month or without its posting, and a live subscription with no period"                                                                                                                                                                                                                                                                                           |
| S10      | Subscriptions guard: drop the version count                                           | 1 of 24               | "refuses at commit a paid invoice without its month or without its posting, and a live subscription with no period"                                                                                                                                                                                                                                                                                           |
| S11      | Subscriptions guard: drop the transition rule                                         | 1 of 24               | "refuses at commit a paid invoice without its month or without its posting, and a live subscription with no period"                                                                                                                                                                                                                                                                                           |
| S12      | Invoices: _one_per_period made non-unique                                             | 0 of 24               | Survives both runs. `_one_open` refuses a second invoice for the month alone, and the billing job takes the subscription’s lock before it invoices. S14 shows the pair is needed                                                                                                                                                                                                                              |
| S13      | Invoices: _one_open made non-unique                                                   | 0 of 24               | Survives both runs. `_one_per_period` refuses a second open invoice for the month alone. S14 shows the pair is needed                                                                                                                                                                                                                                                                                         |
| S14      | Invoices: both _one_per_period and _one_open made non-unique                          | 1 of 24               | "refuses, in the database, a second invoice for a month, one for any other month, figures not the version’s, and another organization’s"                                                                                                                                                                                                                                                                      |
| S15      | Invoices: drop the composite key to the version's price (_price_from_version)         | 1 of 24               | "refuses, in the database, a second invoice for a month, one for any other month, figures not the version’s, and another organization’s"                                                                                                                                                                                                                                                                      |
| S16      | Invoice guard: drop issued-on-insert                                                  | 1 of 24               | "refuses at commit a paid invoice without its month or without its posting, and a live subscription with no period"                                                                                                                                                                                                                                                                                           |
| S17      | Invoice guard: drop _subscription_matches                                             | 1 of 24               | "refuses, in the database, a second invoice for a month, one for any other month, figures not the version’s, and another organization’s"                                                                                                                                                                                                                                                                      |
| S18      | Invoice guard: drop _subscription_renews                                              | 1 of 24               | "ends with the month paid for: no dunning, no refund, undone while covered, and nothing after"                                                                                                                                                                                                                                                                                                                |
| S19      | Invoice guard: drop _next_period                                                      | 1 of 24               | "refuses, in the database, a second invoice for a month, one for any other month, figures not the version’s, and another organization’s"                                                                                                                                                                                                                                                                      |
| S20      | Invoice guard: drop _figures_fixed on update                                          | 1 of 24               | "refuses, in the database, a second invoice for a month, one for any other month, figures not the version’s, and another organization’s"                                                                                                                                                                                                                                                                      |
| S21      | Invoice guard: drop _settled_once on update                                           | 1 of 24               | "refuses at commit a paid invoice without its month or without its posting, and a live subscription with no period"                                                                                                                                                                                                                                                                                           |
| S22      | Periods: drop the exclusion constraint _no_overlap                                    | 0 of 24               | Survives both runs. The period guard’s `_contiguous` refuses an overlapping period first, under the subscription’s lock                                                                                                                                                                                                                                                                                       |
| S23      | Periods: drop _one_per_invoice                                                        | 0 of 24               | Survives both runs. A period comes only from a paid invoice (`_from_paid_invoice`), an invoice is paid once (`_settled_once`), and `_contiguous` refuses a second period at the same start                                                                                                                                                                                                                    |
| S24      | Period guard: drop _contiguous                                                        | 1 of 24               | "refuses at commit a paid invoice without its month or without its posting, and a live subscription with no period"                                                                                                                                                                                                                                                                                           |
| S25      | Period guard: drop _from_paid_invoice                                                 | 1 of 24               | "refuses at commit a paid invoice without its month or without its posting, and a live subscription with no period"                                                                                                                                                                                                                                                                                           |
| S26      | Period guard: drop _trial_valid                                                       | 1 of 24               | "refuses at commit a paid invoice without its month or without its posting, and a live subscription with no period"                                                                                                                                                                                                                                                                                           |
| S27      | Period guard: drop immutability                                                       | 1 of 24               | "refuses at commit a paid invoice without its month or without its posting, and a live subscription with no period"                                                                                                                                                                                                                                                                                           |
| S28      | Drop the deferred subscription_invoices_paid_settled (grants and posts)               | 1 of 24               | "refuses at commit a paid invoice without its month or without its posting, and a live subscription with no period"                                                                                                                                                                                                                                                                                           |
| S29      | Drop the deferred organization_subscriptions_live_covered                             | 1 of 24               | "refuses at commit a paid invoice without its month or without its posting, and a live subscription with no period"                                                                                                                                                                                                                                                                                           |
| S30      | Drop append-only on subscription_payment_events                                       | 1 of 24               | "applies the same verified event once, and the same Idempotency-Key returns the same subscription"                                                                                                                                                                                                                                                                                                            |
| S31      | Drop subscription_payment_events_once                                                 | 0 of 24, then 1 of 24 | Survived the recorded run: the application finds a repeated event under the subscription’s lock before it applies anything. The test now writes a second row past the application, and fails: "applies the same verified event once, and the same Idempotency-Key returns the same subscription"                                                                                                              |
| S32      | Drop append-only on subscription_dunning_notices                                      | 1 of 24               | "writes each step once, on days 0, 3 and 7, keeps every entitlement until the fourteenth day ends, then the baseline applies with no job run"                                                                                                                                                                                                                                                                 |
| S33      | Drop subscription_dunning_notices_once                                                | 3 of 24               | "writes each step once, on days 0, 3 and 7, keeps every entitlement until the fourteenth day ends, then the baseline applies with no job run"; "a payment within the sequence keeps every entitlement; one after it pays nothing, whether the job ran first, after, or at once, in rounds"; "ends a subscription whose first invoice stays unpaid through the sequence as never_paid, having granted nothing" |
| S34      | Entitlements: the dunning grace 14 days becomes 15                                    | 2 of 24               | "writes each step once, on days 0, 3 and 7, keeps every entitlement until the fourteenth day ends, then the baseline applies with no job run"; "no subscription transition changes a listing, its fee, who may see it or what search finds: subscribe, pay, downgrade, renew, dunning, the lapse by the clock and by the job, cancel and never paid"                                                          |
| S35      | Entitlements: a cancelled subscription keeps the 14-day grace                         | 2 of 24               | "starts a trial live at once, once per plan; its first invoice comes seven days before it ends (ADS-026)"; "ends with the month paid for: no dunning, no refund, undone while covered, and nothing after"                                                                                                                                                                                                     |
| S36      | Entitlements: the current version, not the month's (a paid downgrade applies at once) | 1 of 24               | "a downgrade switches capability off when its month begins, explains it with the route to restore, and deletes nothing; an upgrade restores delivery by itself"                                                                                                                                                                                                                                               |
| S37      | Entitlements: any subscription's periods count, not only a live one's                 | 0 of 24, then 1 of 24 | Survived the recorded run: no path leaves a subscription that is not live inside a paid month, so the dates alone excluded every one. The test now ends a subscription inside its month by a direct write, and fails: "grants nothing while its first invoice is unpaid; the verified payment makes it live, grants the month and posts it to the ledger"                                                     |

### Decisions a human might have made differently (slice 3)

- **Subscriptions live in the fees module.** Their payments share the provider, the
  event router, the finance queue and reconciliation with listing fees, so they sit
  where those are.
- **Entitlements are read from the database on every request**, by one SQL function.
  There is no cache, so ADS-021 holds by construction rather than by invalidation.
- **The baseline grants no promoted placement**, so advertising follows a subscription
  (above).
- **Seats are members plus open invitations.** An invitation holds a seat, so that
  inviting cannot outrun the count. Accepting an open invitation past a lowered count
  is refused, and the invitation stays open rather than being cancelled.
- **Calendar months, invoiced seven days ahead, due on the first day.** The dunning
  sequence runs on days 0, 3 and 7, and lapses at 14. These numbers are choices; the
  specification asks only that the sequence be documented.
- **No proration and no immediate change.** _Superseded on 2026-12-15 for upgrades, which
  take effect at once, still with no proration._ A change applies from the next month, up or
  down. This is ADS-025's "no partial-period refund" applied to changes as well.
- **A pending or cancelling subscription cannot change plan.** Cancel, then subscribe.
- **Promotions bill at the newest standard version once they end. Standard versions are
  grandfathered.** A price rise reaches new subscribers only.
- **A payment after the sequence completes pays nothing.** It is judged by the platform's
  clock at the moment the payment is applied, and goes to finance as `invoice_void`.
  The alternative, reinstating a lapsed subscription on a late payment, would reopen a
  closed period.
- **Subscription disputes are queued, not reversed** (above). _Superseded on 2026-12-15._
- **The plan price is `Money`**, `{ amountMinor, currency }`, and only the billing
  currency is accepted. The money rule forbids a bare number, and FEE-018 settles the
  currency.
- **Changing a subscription requires an `Idempotency-Key`.** It can void an invoice and
  issue another, so it is a money mutation.

### Not built in slice 3, and owed

- Storefront tiers and advertising credits, which ORG-027 and ADS-020 name.
- Consumers for feed access (slice 4) and analytics depth (slice 5).
- Showing the terms before purchase: the frontend's half of ADS-025.
- A stored payment method and automatic charging, behind `[GATE-PSP]`.
- A cooling-off right, LEG-022, behind `[GATE-LEGAL]`.
- Reversing a subscription on a lost dispute, for the product owner to decide. _Built on
  2026-12-15, at the product owner's answer._
- Upgrades that take effect at once, with proration, if the product owner wants them.
  _Built on 2026-12-15, at once and without proration, at the product owner's answer._

### Slice 3 migration

`1797200000000-Subscriptions`, the first of the block reserved for slice 3. It:

- creates seven tables and their guards: `subscription_plans`,
  `subscription_plan_versions`, `organization_subscriptions`, `subscription_invoices`,
  `subscription_periods`, `subscription_payment_events` and
  `subscription_dunning_notices`;
- creates the function `pmtp_organization_entitlements`;
- adds `subscription_invoice_id` and the `subscription_dispute` outcome to the finance
  queue, `fee_reconciliation_items`;
- adds five organization notice kinds.

Every foreign key has an index. It was applied on the scratch database
`pmtp_p8s3_scratch`, four ways (`migration-check3.sh` in the session's scratch
directory):

1. **Fresh.** All 35 migrations applied in order from an empty schema. Every integration
   and e2e run also rebuilds its schema this way. The listing-fee e2e run then populated
   the database: 5 users, 3 organizations, 3 memberships, a listing, a fee invoice and 5
   notices.
2. **Populated, reverted.** `migration:revert` dropped the seven tables, the function
   and the finance queue's column, and restored the notice kinds. Every row counted in
   step 1 was still there.
3. **Populated, applied again.** The seven tables, the function and the column are back,
   and every counted row is as it was.
4. **Refused while subscription records exist.**
   - The subscriptions e2e run left a plan, a version, a subscription, an invoice and a
     subscription notice.
   - `migration:revert` was refused with `55000`: "Cannot revert
     Subscriptions1797200000000 while it holds records the earlier schema cannot: 1
     plan(s), 1 subscription(s), 1 subscription notice(s)."
   - The revert runs in one transaction, so nothing was dropped. The tables, the
     function, the column and the migration's record all remain.

No seed data for subscriptions was added.

### Slice 3 recorded runs

All runs used this session's own databases: `pmtp_p8s2_test` and a scratch
`pmtp_p8s3_scratch`, with Redis index 7. None used the default test database.

| Run                                                                    | Result                                                                                                                                                                | Cause and fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `subscriptions.spec.ts`, first runs                                    | assertion and setup failures, none in the product                                                                                                                     | Test fixes: terms acceptance compared with the subscription's own start, not the suite's; notices sorted before they are compared; casts for parameters PostgreSQL could not infer; an invoice voided in its own transaction before a foreign-key case; the billing job run before asserting, because a refused request rolls back its own settling; a second between two plan changes; a support agent refused with `404`, as the policy conceals, not `403`; the raw trial insert made after the pending subscription is cancelled                                                                                                                                  |
| `evaluate.spec.ts`                                                     | the step-up action list differed                                                                                                                                      | `SubscriptionPlanManage` joined `STEP_UP_ACTIONS` on purpose, and the test's list was extended to match                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `subscriptions.e2e-spec.ts`, first runs                                | `400` on several requests                                                                                                                                             | Idempotency keys under 8 characters, renamed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| lint                                                                   | `no-unsafe-return`, `require-await` and an unused import                                                                                                              | Fixed in the code, none suppressed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Mutation run 1, recorded above                                         | 37 mutations, 24 tests; S12, S13, S22, S23, S31 and S37 survive                                                                                                       | S31 and S37 given direct tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Mutation run 2, the six survivors                                      | S31 and S37 caught; S12, S13, S22 and S23 survive                                                                                                                     | A pair, and guards behind the period guard, as recorded above. Every restore byte for byte                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `subscriptions.spec.ts` and `subscription-seats.spec.ts`, strengthened | 27 of 27                                                                                                                                                              | The new race for the last seat among them                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Migration, four ways                                                   | as recorded above                                                                                                                                                     | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `pnpm verify`, first full run                                          | unit: 1 of 2,197 failed, in `pay-boundaries.spec.ts`: the custody scan (FEE-013) found the word in a doc comment of this slice's, in `packages/contracts/src/fees.ts` | The comment was reworded. The scan was not changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Full run 2: lint, typecheck, build, unit, integration, e2e             | lint, typecheck and build pass; unit 2,197 of 2,197; integration 1,114 of 1,114 in 60 files; e2e 7 of 324 failed                                                      | Two route-wide e2e suites did not yet know this slice's routes. `identity-authorization.e2e-spec.ts` (six tests): the public plan list, `GET /subscription-plans`, was not on its allowlist of public routes. It joined the allowlist with its reason (ADS-025: terms are seen before purchase). `organization-authorization.e2e-spec.ts` (one test): the five organization subscription routes had no case. They joined its list of later phases' routes, each covered by prefix in `subscriptions.e2e-spec.ts`, which proves another organization's administrator refused, a signed-out caller refused and nothing written. This is the pattern slices 1 and 2 used |
| Run 3: lint, typecheck, e2e, realtime                                  | lint and typecheck pass; e2e 324 of 324 in 34 files; realtime 6 of 6                                                                                                  | Unit and integration were not re-run: only two e2e test files changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `pnpm format:check`                                                    | fails on three files only, none of them this slice's                                                                                                                  | The untracked `docs/testing/` files, which are not this session's work and are not committed. CI checks a clean checkout without them                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `pnpm docs:api`                                                        | exit 0                                                                                                                                                                | The OpenAPI document and the Postman collection are regenerated in the same commit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| CI, first run on the pull request                                      | four checks pass; `Tests` cancelled at its 25-minute limit during the realtime step, every test that had run passing                                                  | The 57 integration files slice 2's run also had took 1,008 seconds on this runner against 703 on slice 2's, with the same tests passing. The job's limit was raised to 40 minutes, with the reason beside it in `ci.yml`. The second run passed all five checks                                                                                                                                                                                                                                                                                                                                                                                                       |

## Slice 4: partners, the feed and no channel sync (PRT-001 to PRT-014, PRT-023 to PRT-031, INV-E1 to INV-E5)

Built from the PRT family of SRS-PMTP-001, read from the PDF, and the INV-E statements in
its section 24.5. Branch `feat/partners-feed`, migration `1797300000000-Partners`, module
`src/modules/partners`. INV-D4 closes here, and INV-D7 is proven for payment details. The
matrix's new PRT section gives each row its implementation and its test.

### Read this first: slice 4 before production

- **Production refuses the partner feed and channel sync at boot** (`FEATURE_PARTNER_FEED`,
  `FEATURE_CHANNEL_SYNC`), until `[GATE-PARTNER]` closes: a signed partner agreement, and
  for the feed, the database role ADR-0008's revisit owes. Both are on in development and
  tests only, like `FEATURE_LIVE_TRACKING`. So no outside party reads production data
  until a human lifts that refusal, and whoever lifts it reads why first.
- **A partner sees an organization's listings only while its plan grants feed access**
  (`feedAccess`, slice 3). The baseline grants none. That decides what a partner is
  offered, never what anyone else sees: no feed change touches a listing, its fee, its
  search entry or its public page.
- **No integration with any marketplace exists, is configured, or is claimed.** The one
  channel slot reports `unconfigured`, the only value its contract admits. No connector
  work is scheduled. PRT-026's written verification is owed before any is, and is the
  product owner's.
- **The access log is never purged.** PRT-004 asks for it to be kept "for the audit
  period", which the specification does not define: its retention periods are proposals
  waiting for counsel (`[GATE-LEGAL]`). Purging it is owed when that period is set.

### ADR-0008 revisited

Recorded in the ADR itself, as a dated section; its status is unchanged, Accepted. In
short:

- **What changed:** an outside party now reads, so a forgotten filter is a disclosure to
  a third party, not a bug.
- **What did not:** a partner's scope is not an organization's. A partner reads the
  published listings of every organization whose plan grants feed access, so a policy
  keyed on `organization_id` has nothing to compare, and writing the publish gate as SQL
  policies is the second language in the schema the ADR rejected. The leak INV-E1 guards
  against is a field, which row-level security does not decide. And CI still connects as
  the owner, so a policy would prove nothing in a test.
- **Decision:** organization-keyed row-level security stays deferred. Partner reads are
  isolated by construction: the partner comes from its credential, never the request;
  every item is built from the public view through a closed allowlist; a partner key is
  refused off the partner surface. A database role for partner reads is the defence in
  depth still owed, before the first production credential is issued.

### The specification against the phase prompt

The prompt's section 4 lists PRT-001 to PRT-012, and its section 6 PRT-023 to PRT-031.
Built from the specification, which asks for more:

- **PRT-004, PRT-006, PRT-013 and PRT-014 are in no part of the prompt.** Each is built:
  every partner request authenticated, attributed, rate limited and logged; credential,
  scope and revocation changes by a platform administrator under step-up, audited; pages
  capped and the agreed daily volume enforced with an alert; and the negative tests.
- **The prompt says the adapter interface and a `ChannelMapping` shape "may exist"**
  behind `FEATURE_CHANNEL_SYNC`. Neither is built: an interface with no implementation
  and no planned one is what `CLAUDE.md` says to skip, and PRT-027 to PRT-030, which
  would use them, are P2 and gated. What is built is what PRT-024 and INV-E4 require: a
  status that can only say `unconfigured`.
- **INV-D7's row named identity evidence and title documents only.** The statement read
  from the PDF names payment details too. The row now carries the real statement, and
  the proof below covers it.
- **The prompt's INV-E5 test "greps the built output".** The specification's INV-E5
  covers "the product, admin interface or documentation". The scan reads both: the built
  contracts, the API's build when present, every string in the API's source, the
  OpenAPI document, the Postman collection, the operations documents and every other
  tracked file. The admin interface's screens and marketing copy are outside this
  repository, so INV-E5, PRT-024 and PRT-025 stay `in-progress` for those halves.

### INV-E1: the allowlist, and adding a field

`partner-feed-fields.ts` is the only place a partner item is made. It has one builder per
field in a closed catalogue of eleven (`PartnerFeedField`). Each builder names every part
it copies and makes a new value. None returns, spreads or copies an object it was given.
The input is the public view of the listing, `PublishedListingReader.read`: the same
answer the public listing page gives, already gate-checked and cut to the listing's
address policy. No entity reaches the feed, and the type requires a builder for every
catalogued field and admits no other.

The evidence is the test the prompt asks for, three ways, in `partner-feed.spec.ts`:

1. **A column added to the database.** Seven tables a listing is read from
   (`listings`, `properties`, `units`, `media_items`, `media_variants`, `organizations`,
   `users`) each gain a column holding a canary value, set on every row. The whole feed
   of a full-scope partner holds none, then the columns are dropped.
2. **A field added to every entity as it loads.** A TypeORM subscriber puts a canary
   property on every entity the application loads. If the feed were switched to entity
   serialisation, the canary would be in it.
3. **A field added to the public view, at every depth.** The reader is wrapped so that
   the view it returns carries a canary key on itself and on every object inside it. The
   feed holds none.

And the exact keys: for a partner of full scope and one of a narrow scope, every item's
keys, at every depth, are exactly the catalogue's for those fields. The unit test
(`partner-feed-fields.spec.ts`) does the same on fixtures under each address policy.

The mutation run (below) replaces one builder with a spread of its input, and replaces
the whole item with the view: both are caught.

### INV-E2, INV-E3: one partner, its own scope, no person

- **INV-E2.** Two partners with different scopes read the feed from every cursor
  position each could send, the other's included: each gets its own changes and its own
  fields, and nothing of the other's. The partner's id comes from its credential, never
  from the request: a cursor carries a position only. The access log holds each partner's
  requests against that partner. A partner key on any other route in the generated API
  document, with or without a user's session beside it, is refused
  `403 PARTNER_SURFACE_ONLY` by a global guard before authentication, and a fingerprint
  of every table shows nothing written (`partners.e2e-spec.ts`). A route added later is
  covered without anyone remembering to.
- **INV-E3.** Every person in the world, seeker, owner, agent and staff, has their id,
  email, name and phone looked for in the whole feed of a full-scope partner, with an
  agent's licence number, an enquiry's text and a moderator's internal note on the
  listing's review. None is there. Guests are people: their account data is in the same
  sweep, and the feed reads no booking.

### INV-E4, INV-E5: no integration, and none claimed

- **INV-E4, PRT-024.** `GET /admin/channel-adapters` reports its one slot
  `unconfigured`, with the feature flag's state beside it. The contract's
  `ChannelAdapterStatus` has that one value, and the e2e reads the OpenAPI document to
  prove the enum is exactly `['unconfigured']`. With `FEATURE_CHANNEL_SYNC` on, it still
  says `unconfigured`, because nothing is configured.
- **INV-E5, PRT-025.** `integration-claims.spec.ts` names sixteen marketplaces, the
  specification's four and twelve more, spelled backwards in the test so that it is not
  itself a hit. None may appear anywhere a user reads, the built output, or any tracked
  file except three that state the rule: the specification, the phase prompt and the
  traceability matrix. This follows the product owner's decision for FEE-013's scan: the
  rule is for what users read, and a document stating the rule would otherwise fail it.
  A new file naming a marketplace fails the test until it is reviewed.
- **PRT-031.** The same spec reads the lockfile for any package that fetches, drives or
  parses other sites, directly or transitively, and the API's syntax tree for any HTTP
  client import or `fetch()` call. There are none, and no file is allowed one.

### Access: credentials, contract, limits (PRT-002 to PRT-007, PRT-013)

- **A key is not a session.** `ppk_<key id>_<secret>`, sent as `X-Partner-Key`. Issuing
  one makes no user, session or membership. The secret is 32 random bytes, stored as its
  SHA-256 alone (`partner_credentials_hash_only`), compared in constant time, and shown in
  the issuing response only. A scan of every table after issuing finds the secret in
  none.
- **Issuing is not idempotent, on purpose.** A replay would have to return the secret
  again, which means keeping it. So no copy is kept, and a second live credential for the
  same environment and integration, not named as the one replaced, is refused
  `409 PARTNER_CREDENTIAL_STATE_INVALID` (`partner_credentials_one_current` beneath it).
- **Rotation overlaps.** A new credential names the one it replaces, which keeps working
  for `PARTNER_CREDENTIAL_OVERLAP_HOURS` (24), then authenticates nothing. Revocation is
  at once, one credential at a time.
- **The contract's end ends access, with nobody acting.** Whether a partner may read is
  decided at every request from its records and the clock: active, a contract reference
  and both instants recorded, the contract in force, a scope approved. No job revokes
  anything. The test reads at the contract's last millisecond and at its end.
- **The default scope is empty.** A partner is born with no contract and no scope, and a
  scope naming no field or no intent is no scope.
- **Administration.** Creating a partner, changing it, approving a scope, issuing and
  revoking a credential are `partner.manage`: platform administrators, in a session with a
  second factor, re-authenticated within five minutes, each change audited. The secret is
  never in the audit record; the key id is.
- **Rate and volume.** A per-minute limit per partner in Redis: a limit only, which fails
  open if Redis cannot answer, because the daily volume behind it is held in PostgreSQL.
  The agreed daily volume of items is counted from the access log under the partner's
  advisory lock, so concurrent reads cannot together exceed it: three rounds of eight
  concurrent reads at a volume of four serve exactly four and refuse four. Past it, `429
PARTNER_VOLUME_EXCEEDED` with the seconds to midnight UTC, one `partner_alerts` row a
  day, and an error-level log line. The profile serves no listing, so the volume never
  refuses it; it is still authenticated, rate limited and logged.
- **The access log.** Every request attributable to a partner, served or refused, is a
  row: partner, credential, route pattern (never the URL, so never a cursor), status,
  items served, correlation id. Append-only by trigger. A request whose key names no
  credential is attributable to no partner, and goes to the application log only,
  without the key.

### The feed (PRT-008, PRT-011, PRT-012)

- **Read-only.** Two `GET` routes on the partner surface, `/partner/listing-changes` and
  `/partner/profile`.
- **A change cursor, deletes explicit.** `partner_feed_changes` is append-only and
  numbered. A listing that stops being offered is a `delete` row, never an omission. The
  cursor is opaque, always set, and always resumes, so a partner polls from it.
- **Only what the publish gate passes, re-checked at the read.** An upsert is offered
  again when it is read: the public read, the organization's feed access and the
  partner's intents, and is served as a delete if any fails. So a withdrawal reaches a
  partner at its next read, before any job. `PartnerFeedSyncJob` writes the delete row
  within `PARTNER_FEED_SYNC_SECONDS` (300) and the length of its run: that is the stated
  bound PRT-011 asks for.
- **Proven for every way out:** withdrawal, takedown, a listing fee lapsing, the
  organization's suspension (INV-D4) and the end of its feed access. Each is a delete at
  the next read and a delete row after the next sync. The end of feed access changes
  nothing else: the listing stays published, public and in search.

### INV-D4 closes

"Organization suspension removes its listings from search, feeds and direct links while
preserving existing bookings." Search, direct links and bookings were proven in phases 3,
4 and 6. The feed is proven here: a suspended organization's listing is a delete at the
partner's next read, before any reaction or job, and in the feed after the sync.

### INV-D7: payment details, and the partner and index surfaces

Phase 2's sweep holds every kind of evidence but no listing, so the index and the feed had
nothing to leak into, and it did not look for payment details.
`restricted-data-exposure.e2e-spec.ts` holds both: evidence and a title deed, a listing
published in the index and in a partner's feed, a subscription paid in the sandbox, and a
payout destination as the dormant guest-payment path stored them. What would show a leak
is read from the database, not listed by hand: every value of every column a payment
detail lives in (`provider_reference`, `provider_event_id`, `account_holder`), every
evidence record's id, hash and storage key, and the field names only those records carry.
Every read in the API document is made anonymously and as a moderator, the partner surface
is read with a live key of full scope, and the outbox, the search documents and the
partner feed's own tables are read whole. None holds any of it.

### Slice 4 mutation runs

Every database guard of the migration, and every application rule the invariants rest on,
was removed one at a time. The specs that prove it were run against each removal, and the
file was then restored byte for byte. The script is `mutate4.py`; it was run in a scratch
worktree on `pmtp_p8s4wt_test` and Redis database 8. The worktree held the same code as the
branch before Prettier reformatted it, so its behaviour was the same.

The first run caught 27 of 31. Four guards survived, because no test wrote to the database
directly past them:

- `partner_credentials_revocation_complete` (P15);
- `partner_credentials_retires_after_issue` (P16);
- `partner_feed_changes_change_valid` (P21);
- `partners_type_valid` and `partners_state_valid` (P24).

The application never writes those rows wrongly, so nothing else reached the guards. Direct
tests were added for each: a revocation without its author, a credential retiring at its
own issue, a feed change of an unknown kind, and a partner of an unknown type or state.
The four were then run again, and each was caught.

| ID  | Removed                                             | Specs                        | Failed / run        | Caught by                                                                                         |
| --- | --------------------------------------------------- | ---------------------------- | ------------------- | ------------------------------------------------------------------------------------------------- |
| P1  | Scopes: immutability (UPDATE and DELETE allowed)    | partners, partner-feed       | 1 / 28              | a scope names only catalogued fields and intents, in order, and never changes                     |
| P2  | Scopes: the numbering check, `_in_order`            | partners, partner-feed       | 1 / 28              | the same                                                                                          |
| P3  | Scopes: `_fields_catalogued`                        | partners, partner-feed       | 1 / 28              | the same                                                                                          |
| P4  | Scopes: `_intents_valid`                            | partners, partner-feed       | 1 / 28              | the same                                                                                          |
| P5  | Partners: `_contract_complete`                      | partners, partner-feed       | 1 / 28              | a contract is a reference and two ordered instants, all or none                                   |
| P6  | Partners: `_limits_valid`                           | partners, partner-feed       | 1 / 28              | the same                                                                                          |
| P7  | Credentials: the refusal to delete                  | partners, partner-feed       | 1 / 28              | a credential is a hash, issued live, revoked once, retired once, … and never deleted              |
| P8  | Credentials: `_issued_live`                         | partners, partner-feed       | 1 / 28              | the same                                                                                          |
| P9  | Credentials: identity and hash immutability         | partners, partner-feed       | 1 / 28              | the same                                                                                          |
| P10 | Credentials: `_revoked_once`                        | partners, partner-feed       | 1 / 28              | the same                                                                                          |
| P11 | Credentials: `_retired_once`                        | partners, partner-feed       | 1 / 28              | the same                                                                                          |
| P12 | Credentials: `_hash_only`                           | partners, partner-feed       | 1 / 28              | the same                                                                                          |
| P13 | Credentials: `_one_current` made non-unique         | partners, partner-feed       | 1 / 28              | the same                                                                                          |
| P14 | Credentials: `_key_once`                            | partners, partner-feed       | 1 / 28              | the same                                                                                          |
| P15 | Credentials: `_revocation_complete`                 | partners, partner-feed       | 0 / 28, then 1 / 29 | survived; caught by the credential test once it revoked without an author                         |
| P16 | Credentials: `_retires_after_issue`                 | partners, partner-feed       | 0 / 28, then 1 / 29 | survived; caught by the credential test once it retired a credential at its issue                 |
| P17 | Access log: append-only                             | partners, partner-feed       | 1 / 28              | logs every request it can attribute, served or refused, … and keeps the log unaltered             |
| P18 | Access log: `_refusal_valid`                        | partners, partner-feed       | 1 / 28              | the feed's changes and the access log are append-only, and an alert is raised once a day          |
| P19 | Access log: `_items_valid`                          | partners, partner-feed       | 1 / 28              | the same                                                                                          |
| P20 | Feed changes: append-only                           | partners, partner-feed       | 1 / 28              | the same                                                                                          |
| P21 | Feed changes: `_change_valid`                       | partners, partner-feed       | 0 / 28, then 1 / 29 | survived; caught by the same test once it wrote a change of an unknown kind                       |
| P22 | Feed items: `_hash_when_present`                    | partners, partner-feed       | 1 / 28              | the feed's changes and the access log are append-only, and an alert is raised once a day          |
| P23 | Alerts: `_once`                                     | partners, partner-feed       | 3 / 28              | the volume tests, sequential and in rounds, and the append-only test                              |
| P24 | Partners: `_state_valid` and `_type_valid`          | partners, partner-feed       | 0 / 28, then 1 / 29 | survived; caught by a new test, a partner is one of the catalogued types, and active or suspended |
| A1  | The whole item is the public view, spread           | integration and field unit   | 21 / 45             | INV-E1's tests: exactly the scope's fields, no added column, entity property or view field        |
| A2  | One builder spreads its input (location)            | integration and field unit   | 5 / 45              | INV-E1's view-field tests, at every address policy                                                |
| A3  | No advisory lock around the daily volume            | partners                     | 1 / 14              | holds the agreed volume when reads race for the last of it, in rounds                             |
| A4  | Feed access is not asked                            | partner-feed                 | 2 / 14              | offers only … organizations whose plan grants feed access; stops offering when it ends            |
| A5  | A contract that has ended still gives access        | partners and the rules' unit | 2 / 43              | ends every credential's access at the contract's end; refuses at the end, to the millisecond      |
| A6  | A partner key is let through on every route         | partners e2e                 | 1 / 4               | refuses a partner key on every route outside the partner surface, and writes nothing              |
| A7  | A listing is offered whatever the partner's intents | partner-feed                 | 2 / 14              | offers only …; keeps each partner to its own changes and its own scope                            |

The application mutations are the ones INV-E1 to INV-E3 rest on:

- **A1 and A2 are INV-E1.** Serialising the public view whole, which is what "return the
  entity" amounts to, fails 21 tests. Spreading only the location fails 5.
- **A6 is INV-E2's surface.** Letting a partner key past the guard fails the denial test
  that drives every route in the API document.

### Decisions a human might have made differently (slice 4)

Recorded rather than asked, because the run was unattended:

1. **No row-level security yet** (ADR-0008's revisit, above), with a database role for
   partner reads owed before the first production credential, and production refusing
   the feed until then.
2. **The feed follows feed access, a subscription capability.** An organization on the
   baseline is in no partner's feed. The alternative, every published listing in every
   feed, would make a partner agreement a decision about every organization's listings.
3. **An upsert is checked again at the read**, so a withdrawal reaches a partner at its
   next read, not only after the sync job. The job's period is still the stated bound.
4. **Expiry is computed, not executed.** No job ends a contract or revokes a credential:
   the instant decides at every request.
5. **The per-minute limit fails open** when Redis cannot answer, and the daily volume,
   held in PostgreSQL, fails closed.
6. **Issuing a credential is not idempotent**, so that no copy of a secret is ever kept.
7. **The access log is kept forever** until the audit period is set (`[GATE-LEGAL]`).
8. **A request with an unknown key is logged by the application only**, since it names no
   partner to attribute it to.
9. **One channel slot, always unconfigured; no adapter interface.** PRT-027 to PRT-030
   build the rest when `[GATE-PARTNER]` closes.
10. **The matrix is a design document for the INV-E5 scan,** beside the specification
    and the phase prompt, because it quotes PRT-025.
11. **Four new error codes:** `PARTNER_SURFACE_ONLY` (403), `PARTNER_ACCESS_REFUSED`
    (403, with the reason), `PARTNER_VOLUME_EXCEEDED` (429) and
    `PARTNER_CREDENTIAL_STATE_INVALID` (409).
12. **A session token on the partner surface is answered as a missing key**, not as an
    expired token, since refreshing it would not help.
    `identity-authorization.e2e-spec.ts` asserts that per route; it never accepted one.
13. **The profile is never refused for the daily volume.** It serves no listing, and a
    partner that has read its volume can still see what it holds. It is still
    authenticated, rate limited and logged.

### Not built in slice 4, and owed

- PRT-015 to PRT-022, referrals: slice 5.
- PRT-027 to PRT-030: P2, behind `[GATE-PARTNER]`.
- The database role for partner reads (ADR-0008's revisit), before a production partner.
- The admin interface's half of PRT-024 and INV-E5, and marketing copy's half of PRT-025.
- PRT-026's written verification, before any connector work is scheduled.
- Purging the access log when the audit period is set.

### Slice 4 migration

`1797300000000-Partners`, hand-written and read line by line. Applied four ways on a
scratch database, `pmtp_p8s4_scratch`:

| Step                                       | What was done                                                                                                                                                         | Result                                                                                                                                                                 |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Fresh                                   | Every migration from an empty schema; the subscriptions e2e run then populated it                                                                                     | 36 migrations, the last `Partners1797300000000`; 7 partner tables and 3 functions; 5 users, 2 organizations, a subscription, an invoice and 79 audit events            |
| 2. Revert over it, with no partner         | `migration:revert`, exit 0                                                                                                                                            | The 7 tables and 3 functions gone; every count above unchanged                                                                                                         |
| 3. Apply again over the populated database | `migration:run`, exit 0, one migration applied                                                                                                                        | The tables and functions back; every count unchanged                                                                                                                   |
| 4. Revert with a partner recorded          | The partners e2e run left no partner behind, because it cleans up after itself, so its revert succeeded, correctly. A partner and a scope were then inserted directly | Refused as a whole: `Cannot revert Partners1797300000000 while partners exist`. The partner, its scope, the 7 tables and all 36 migrations were still there afterwards |

### Slice 4 recorded runs

Every run used this session's own databases, never the default test database:

- `pmtp_p8s2_test` with Redis index 7, for the branch;
- `pmtp_p8s4wt_test` with Redis index 8, for the mutation worktree;
- a scratch `pmtp_p8s4_scratch` with Redis index 9.

| Run                                                         | Result                                                                                                                         | Cause and fix                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typecheck and lint, first runs                              | implicit `any`, untyped header arrays, a union narrowed on the wrong field, an unbound method spy and unnecessary assertions   | Fixed in the code, none suppressed                                                                                                                                                                                                                                                                                     |
| `evaluate.spec.ts`                                          | the step-up and open-refusal lists differed                                                                                    | `PartnerManage` joined `STEP_UP_ACTIONS` on purpose, as a staff operation whose refusal is open, and the test's lists were extended to match                                                                                                                                                                           |
| `partners_contract_complete`, first test run                | a contract with a reference and a start but no end was accepted                                                                | `contract_ends_at > contract_starts_at` is unknown when the end is NULL, and PostgreSQL passes a CHECK that is unknown. The end is now required by name, and the contract test writes a contract without one. In the same pass the scope CHECKs were relaxed to accept an empty list, which restates the empty default |
| `partners.spec.ts`, the volume test                         | 1 failed: the profile was refused once the volume was read                                                                     | A design gap, not a test fault: the profile serves no listing. It is no longer metered (decision 13), and is still authenticated, rate limited and logged                                                                                                                                                              |
| `partner-feed-off.spec.ts`                                  | 1 of 2 failed                                                                                                                  | `checkedAt` was compared with the instant before an administrator's sign-in moved the test clock. The test reads the clock after it                                                                                                                                                                                    |
| Prettier                                                    | the branch's new files were not formatted                                                                                      | Formatted; CI's format check would have failed                                                                                                                                                                                                                                                                         |
| Mutation run 1, recorded above                              | 31 mutations; P15, P16, P21 and P24 survive                                                                                    | Direct tests added for the four                                                                                                                                                                                                                                                                                        |
| Mutation run 2, the four survivors                          | all four caught; every restore byte for byte                                                                                   | —                                                                                                                                                                                                                                                                                                                      |
| `partners.spec.ts`, strengthened                            | 15 of 15                                                                                                                       | —                                                                                                                                                                                                                                                                                                                      |
| Migration, four ways                                        | as recorded above                                                                                                              | —                                                                                                                                                                                                                                                                                                                      |
| `pnpm docs:api`                                             | exit 0                                                                                                                         | The OpenAPI document and the Postman collection (33 folders, 288 requests) are regenerated in the same commit                                                                                                                                                                                                          |
| Full run on the branch: lint, typecheck, build, every suite | all pass: unit 2,272 of 2,272 in 77 files; integration 1,144 of 1,144 in 63 files; e2e 333 of 333 in 36 files; realtime 6 of 6 | The volume, profile and append-only tests above were already in it                                                                                                                                                                                                                                                     |
| `pnpm format:check`                                         | fails on three files only, none of them this slice's                                                                           | The untracked `docs/testing/` files, which are not this session's work and are not committed. CI checks a clean checkout without them                                                                                                                                                                                  |

## Slice 5: referrals and analytics (PRT-015 to PRT-022, INV-E6, ANL-001 to ANL-025)

Built from the PRT family's referral rows and section 21 of SRS-PMTP-001, read from the
PDF, with DEC-21 for the attribution model. Branch `feat/referrals-analytics`, migration
`1797400000000-ReferralsAndAnalytics`. Referrals live in `src/modules/partners`, beside the
registry, because a referral is a partner's. Analytics is a new module,
`src/modules/analytics`. INV-E6 closes here. The matrix gives each PRT and ANL row its
implementation and its test. ANL had no rows before this slice.

### Read this first: slice 5 before production

- **Production refuses referral tracking at boot** (`FEATURE_REFERRAL_TRACKING`,
  `[GATE-DPIA]`). It is on in development and tests only, like `FEATURE_LIVE_TRACKING`.
  A placeholder `REFERRAL_SIGNING_SECRET` is refused whenever tracking is on. The lawful
  basis, the assessment, and the cookie and privacy notice are owed before anyone lifts
  it (PRT-020).
- **No referral commission is computed.** PRT-021 asks the partner report for "earned
  commission ... computed from the ledger". The ledger holds no partner commission, and
  ADR-0010 dropped commission on stays. Whether an affiliate is paid, how much, and from
  what, is the product owner's decision. The report's `earnedCommission` is `null`, not
  zero, and PRT-021 stays `in-progress`.
- **Analytics goes to no one outside the platform.** There is no third-party processor,
  SDK, tag or pixel. `analytics-boundary.spec.ts` fails on any import that could send
  analytics anywhere (ANL-024).
- **Nothing in analytics is purged yet.** ANL-023's retention schedule waits on counsel
  (`[GATE-LEGAL]`). A person appears in analytics only as a random pseudonym, and deleting
  their `analytics_subjects` row leaves their events anonymous. No job does that yet.
- **Three modules now publish facts to the outbox,** each in the transaction that makes
  the change: `lead.enquiry_received` (leads), `viewing.confirmed` (viewings), and
  `booking.requested`, `booking.accepted`, `booking.declined` and `booking.expired`
  (bookings), once per booking, beside the existing notices, which go once per
  recipient. Analytics and attribution read them; nothing else changed in those modules.

### The specification against the phase prompt

The prompt's sections 5 and 7 summarise the rows. Built from the specification, which
asks for more and in places for something else:

- **PRT-019 and PRT-021 are in no part of the prompt.** PRT-019 is built: each partner's
  terms say what counts as a conversion, and each credit records the version in force.
  PRT-021 is built except its commission, above.
- **The prompt says "last touch within 30 days".** PRT-018 asks for the model to be
  documented as either last touch or first touch; DEC-21 chose last touch within a 30-day
  window. PRT-017 makes the window configurable: `REFERRAL_ATTRIBUTION_DAYS`, 30 by
  default, at most 90, kept on each arrival so a change applies only to later arrivals.
- **The prompt says "lawful basis recorded".** PRT-020 asks that attribution be stored only
  with a lawful basis and be covered by the cookie and privacy notice, behind
  `[GATE-DPIA]`. The code relies on no cookie and no cross-site identifier, and production
  refuses it until the gate closes. Recording the basis is the product owner's and
  counsel's, so PRT-020 stays `in-progress`.
- **The prompt's analytics section leaves out ANL-003, ANL-005, ANL-006, ANL-013 to
  ANL-018 and ANL-021 to ANL-025.** Built: the event envelope (ANL-003), versioning
  (ANL-005), idempotency (ANL-006), settling times (ANL-013), the partner's report
  (ANL-016) and no third party (ANL-024). Partly built: the organization's figures
  (ANL-014, ANL-015), pseudonymisation (ANL-023) and reproducible revenue (ANL-025). Not
  built: staff and operational dashboards (ANL-017, ANL-018) and exports (ANL-021,
  ANL-022).
- **The prompt asks for "small-cell suppression" (ANL-020).** The specification asks for
  suppression "where they could reveal another party's figures". No figure shown to an
  organization includes another party's activity: each counts its own listings, leads
  and bookings. So nothing is suppressed, and the rule is owed before any benchmark or
  market figure is shown. ANL-020 stays `in-progress`.
- **ANL-011 asks for gross booking value, net revenue, platform commission and host
  earnings.** Under ADR-0010 the platform takes no money for stays, so three of the four
  have nothing to be computed from. Platform revenue is defined and reported. Whether the
  other three are withdrawn under ADR-0010's rule is the product owner's call; the row
  stays `in-progress`.
- **The prompt's "done when" is not met by this slice,** and phase 8 does not close with
  it: INV-E5 waits on the admin interface, outside this repository, and the rows above
  that are not `verified` name what they wait for.

### Referrals: the link, the arrival, the claim (PRT-015 to PRT-017)

`docs/partners/referral-attribution.md` is the written rule a partner is shown. In short:

- **The link.** A platform administrator, in a step-up session, records a partner's terms
  and issues links (`POST /admin/partners/{partnerId}/referral-terms` and
  `/referral-links`), both audited. A link names the partner, the target (a listing, a
  search or a storefront), an optional campaign, and an HMAC-SHA256 signature over a
  versioned message of all of them, compared in constant time. Issuing one stores
  nothing: the signature is the record.
- **The arrival.** `POST /referral-arrivals` takes the link's values, with or without a
  session. A broken signature, or a partner not active with its contract in force, is
  refused `422 REFERRAL_LINK_INVALID`, with the rule that failed, and writes nothing. A
  counted arrival by someone signed in is theirs at once. A counted arrival by someone
  signed out answers a one-time token, stored only as its hash.
- **The claim.** `POST /referral-arrivals/claims`, signed in, binds that arrival to the
  person, once, while its window is open. The database lets an arrival change in that
  one way only (`referral_arrivals_claimed_once`), and never be deleted.
- **No cookie.** Referral tracking sets nothing in the browser. The frontend keeps the token
  and sends it back once. (Since 2026-12-18 the platform sets one cookie, the sign-in's
  HttpOnly refresh token. It is strictly necessary, holds nothing but the session, and
  tracks nobody.)

### PRT-022: exclusions, at the arrival and again at the conversion

Recorded with their rule, counted for nobody, and given no token, in this order:

1. **`bot`**: no user agent, or one matching `BOT_USER_AGENTS` (crawlers, link previewers,
   monitors, headless browsers and scripted clients);
2. **`internal`**: the caller holds a platform role, or a support agent acts as them;
3. **`self_referral`**: the caller belongs to the organization owning the link's listing
   or storefront.

The same rules are applied again when a conversion happens, to who the converter is by
then. An organization's members may neither enquire about nor ask to view its listings, so
a self-referral at conversion is someone who joined after asking. The test proves both
rules on paths the application allows, each beside a control that is credited:

- a seeker arrives, enquires and asks for a viewing as a stranger, then joins the agency,
  and their viewing is confirmed: nobody is credited;
- a visitor arrives, is given a platform role, and enquires: nobody is credited, while a
  second visitor doing the same without the role is.

### PRT-018, PRT-019 and INV-E6: last touch, the terms in force, one credit

When a conversion's fact is delivered (`lead.enquiry_received`, `viewing.confirmed`,
`booking.accepted`), `ReferralAttribution` finds the person's last touch:

- of their arrivals that are counted, claimed by then, before the conversion, and inside
  their window, the latest;
- ties on the instant go to the greater id.

The last touch's partner is credited only when, at the conversion, it is active with its
contract in force and its terms then in force count this kind. Otherwise nobody is
credited, and an earlier partner never inherits it.

**INV-E6 is the database's.** `referral_attributions_once`, a unique constraint on the
conversion, holds one credit per conversion. The use-case also looks first, but the
mutation run shows the look is not what holds it:

- with the constraint dropped and the look kept, both INV-E6 tests fail;
- with the look removed and the constraint kept, every test passes.

The tests:

- **Eight rounds of eight concurrent deliveries of one conversion,** each on its own
  connection, after the seeker touched two partners: one credit each round, to the last
  touch.
- **Six rounds of two partners' credits for one conversion, raced in raw transactions:** one
  lands and the other is refused `23505` by `referral_attributions_once`.

The database also refuses a credit that does not follow from its arrival
(`referral_attributions_from_arrival`), which means any of these:

- another partner's arrival;
- an excluded arrival;
- an unclaimed arrival;
- an arrival claimed after the conversion;
- a conversion at or before the arrival, or after its window.

It refuses a credit under terms that do not count its kind
(`referral_attributions_terms_count`), and any change to a credit
(`referral_attributions_append_only`). Terms are numbered in order and never change.

### PRT-021 and ANL-016: the partner's own report

`GET /partner/referral-report`, with the partner's own key, gives these counts over a
period, logged in the partner access log:

- its counted arrivals;
- its excluded arrivals, by rule;
- its credits, by kind.

It needs referral tracking on and the contract in force, not the feed or a scope: a
referral partner may never be offered a listing. The test gives two partners arrivals and
credits, and shows each one only its own. A suspended partner is refused.

### Analytics: the closed taxonomy (ANL-001 to ANL-006)

`analytics-taxonomy.ts`, `docs/analytics/event-taxonomy.md` and the database's list of
names and versions are one list. A test fails if any of the three disagree.

- **Eight events,** each derived from one outbox event: `listing_published`,
  `listing_unpublished`, `enquiry_received`, `viewing_confirmed`, `booking_requested`,
  `booking_accepted`, `booking_declined` and `booking_expired`.
- **Payments are not events.** Money reaches the figures from the ledger alone, which
  also reflects a lost dispute.
- **ANL-002:** an event is written only when its trigger, committed with the change, is
  delivered. The test rolls a change back and finds nothing recorded.
- **ANL-003:** each event carries an id, the instant, the version, the correlation id and
  the subject. A person is a random pseudonym, which only `analytics_subjects` links to
  an account, and one pseudonym names one person (`analytics_subjects_pseudonym_once`).
- **ANL-004:** an event takes its declared properties, one at a time by name and type. A
  payload carrying an email, phone, message, coordinates, password, token, secret,
  provider reference, account holder, account ending, storage key, free-text reason and
  more yields none of them.
- **ANL-005:** a digest of each released schema is pinned: its subject's kind, and each
  property's name, type and values. Editing a released entry fails the test. The change
  goes in as a new version beside the old one, and two versions may share a trigger. A
  second test shows the digest moves for every change a consumer would feel: an added,
  removed or renamed property, a changed type, an added or removed value, a changed
  subject. It also shows the digest stays for a change no consumer sees: the owner, the
  prose, or where a property is read from.
- **ANL-006:** an event's id is derived from its name, version and the fact it records. A
  redelivery records nothing new, and eight deliveries racing in eight rounds record one
  event each round.

### Analytics: metrics (ANL-007 to ANL-013)

`metric-definitions.ts` defines nine metrics. Each definition names its numerator,
denominator, filters, time basis, time zone, period boundary (`[from, until)`),
transaction types and settling time, and is served beside every figure.

- **ANL-008:** each count is one stage of one family. There are two conversions, each
  between two named stages within one transaction type:
  - lead to viewing, per long-term intent;
  - booking request to acceptance, for short stays.

  Both stage counts are served beside the share. No figure adds leads, viewings,
  bookings or payments together.

- **ANL-009 and ANL-010:** `GET /admin/analytics/revenue`, for platform administrators and
  finance, reads the platform revenue account in the ledger. It reports one figure per
  currency and kind, net of reversals, and never adds currencies. The test posts one
  kind in two currencies and gets two figures, nets a reversed fee out, and matches a
  subscription invoice's total.
- **ANL-012:** nights accepted are counted on the property's local stay dates, split at the
  period boundary. Every other figure is on UTC instants, and says so.
- **ANL-013:** a figure is `provisional` until its metric's settling time after the period
  ends.

### ANL-014, ANL-015 and ANL-019: an organization's own figures

`GET /organizations/{organizationId}/analytics` serves one organization's figures to its
administrators. Basic figures are shown to every plan. Conversions are shown at the
advanced analytics depth, and at the basic depth they are withheld with the reason and
the route to a plan that shows them (ADS-022).

**ANL-019:** `analytics_events` is organization-owned. It is read only through
`TenantScopedRepository`, in the scope of the caller's administrator memberships narrowed
to the organization asked about. The lint rule refuses it otherwise, and the scoping
proof (`tenant-scoping-tables.spec.ts`) covers it. Authorization is in the use-case.

What each caller gets:

- **someone who is not a member**, platform staff included: told the organization does
  not exist;
- **a member who is not an administrator:** refused;
- **an administrator of two organizations:** each organization's figures, apart.

ANL-015's agent view is not built, so an agent is refused. ANL-014's listing views,
response times, occupancy and revenue are not built, and payouts do not exist under
ADR-0010.

### Slice 5 mutation runs

Every database guard of the migration, and every application rule the referral and
analytics rows rest on, was removed or changed one at a time. The specs that prove it were
run against each change, and the file was then restored byte for byte. The script is
`mutate5.py`; it was run in the scratch worktree on `pmtp_p8s4wt_test` and Redis
database 8. The worktree held the branch's code, and the branch's copies of the mutated
files were taken from the run's own pristine backups.

**Run 1, 51 mutations: 47 caught, 4 survived.**

- **R23 and R24 survive by design.** They remove the attributions' kind CHECK and the
  foreign key to the terms version. The attribution trigger refuses the same rows first,
  under `referral_attributions_terms_count`: an uncounted kind, or a version that does
  not exist and so counts nothing. Terms are never deleted. Both stay as a second line
  behind the trigger.
- **A3 survives, as it should.** It removes the use-case's look for an existing credit, and
  every test still passes, because the unique constraint holds INV-E6. R14 is the
  converse: the constraint dropped and the look kept, and both INV-E6 tests fail.
- **A14 was a gap.** It let a platform-role holder claim an arrival, and no test tried. A
  test now has a support agent and the agency's own agent try to claim a signed-out
  visitor's token. Both are refused, and the visitor then claims it.
- **A23 was added in run 2** for the same rule's other half: the target organization's own
  member.

**Run 2, A14 and A23: both caught.**

Two of the caught changes were caught only because the tests were strengthened while the
run was planned:

- **A19**, the scope no longer narrowed to the organization asked about, is caught by an
  administrator of two organizations.
- **A22**, revenue summed across currencies, is caught by one fee kind posted in two
  currencies.

The seven constraints R3, R9 to R13 and R29 are caught by direct tests written for them
then.

| ID  | Removed or changed                                                  | Failed / run                 | Caught by                                                                                                                         |
| --- | ------------------------------------------------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| R1  | Terms: drop immutability (UPDATE and DELETE allowed)                | 1 / 15                       | "terms are numbered in order, count a kind of conversion, and never change"                                                       |
| R2  | Terms: drop the numbering check (_in_order)                         | 1 / 15                       | "terms are numbered in order, count a kind of conversion, and never change"                                                       |
| R3  | Terms: drop _kind_valid                                             | 1 / 15                       | "terms are numbered in order, count a kind of conversion, and never change"                                                       |
| R4  | Arrivals: drop the refusal to delete                                | 1 / 15                       | "an arrival is never deleted, and changes only by its one claim"                                                                  |
| R5  | Arrivals: drop _claimed_once (any change allowed)                   | 1 / 15                       | "an arrival is never deleted, and changes only by its one claim"                                                                  |
| R6  | Arrivals: a claimed arrival may be claimed again                    | 1 / 15                       | "an arrival is never deleted, and changes only by its one claim"                                                                  |
| R7  | Arrivals: drop _window_valid                                        | 1 / 15                       | "an arrival is never deleted, and changes only by its one claim"                                                                  |
| R8  | Arrivals: drop _token_valid                                         | 2 / 15                       | "an arrival is never deleted, and changes only by its one claim", and 1 more                                                      |
| R9  | Arrivals: drop _token_once                                          | 1 / 15                       | "an arrival is well formed: its target, campaign, rule, claim and token"                                                          |
| R10 | Arrivals: drop _claim_complete                                      | 1 / 15                       | "an arrival is well formed: its target, campaign, rule, claim and token"                                                          |
| R11 | Arrivals: drop _exclusion_valid                                     | 1 / 15                       | "an arrival is well formed: its target, campaign, rule, claim and token"                                                          |
| R12 | Arrivals: drop _target_valid                                        | 1 / 15                       | "an arrival is well formed: its target, campaign, rule, claim and token"                                                          |
| R13 | Arrivals: drop _campaign_valid                                      | 1 / 15                       | "an arrival is well formed: its target, campaign, rule, claim and token"                                                          |
| R14 | INV-E6: drop referral_attributions_once (the app pre-check stays)   | 2 / 15                       | "credits one conversion once, when its deliveries race on separate connections, in rounds", and 1 more                            |
| R15 | Attributions: drop append-only                                      | 1 / 15                       | "a credit comes only from a counted, claimed arrival of that partner, within its window, under te…"                               |
| R16 | Attributions: drop _from_arrival entirely                           | 1 / 15                       | "a credit comes only from a counted, claimed arrival of that partner, within its window, under te…"                               |
| R17 | Attributions: credit an excluded arrival                            | 1 / 15                       | "a credit comes only from a counted, claimed arrival of that partner, within its window, under te…"                               |
| R18 | Attributions: credit past the window                                | 1 / 15                       | "a credit comes only from a counted, claimed arrival of that partner, within its window, under te…"                               |
| R19 | Attributions: credit a claim made after the conversion              | 1 / 15                       | "a credit comes only from a counted, claimed arrival of that partner, within its window, under te…"                               |
| R20 | Attributions: credit another partner’s arrival                      | 1 / 15                       | "a credit comes only from a counted, claimed arrival of that partner, within its window, under te…"                               |
| R21 | Attributions: credit at the arrival instant                         | 1 / 15                       | "a credit comes only from a counted, claimed arrival of that partner, within its window, under te…"                               |
| R22 | Attributions: drop _terms_count                                     | 1 / 15                       | "a credit comes only from a counted, claimed arrival of that partner, within its window, under te…"                               |
| R23 | Attributions: drop _kind_valid (the trigger refuses first)          | 0 / 15                       | Survives, as expected: the attribution trigger refuses an uncounted kind first (`_terms_count`), so no insert reaches this CHECK  |
| R24 | Attributions: drop _terms_fk (the trigger refuses first)            | 0 / 15                       | Survives, as expected: a version that does not exist counts no kind, so `_terms_count` refuses first, and terms are never deleted |
| R25 | Analytics: drop _in_taxonomy                                        | 1 / 9                        | "records nothing the database did not commit, and nothing outside the taxonomy, which the databas…"                               |
| R26 | Analytics: drop _subject_valid                                      | 1 / 9                        | "records nothing the database did not commit, and nothing outside the taxonomy, which the databas…"                               |
| R27 | Analytics: drop _properties_object                                  | 1 / 9                        | "records nothing the database did not commit, and nothing outside the taxonomy, which the databas…"                               |
| R28 | Analytics: drop append-only                                         | 1 / 9                        | "records nothing the database did not commit, and nothing outside the taxonomy, which the databas…"                               |
| R29 | Analytics: drop _pseudonym_once                                     | 1 / 9                        | "records one event for each committed fact of the taxonomy, built from its declared properties al…"                               |
| A1  | At conversion: a platform role is not asked                         | 1 / 15                       | "records known bots, staff and the linked organization’s own members as excluded, with the rule a…"                               |
| A2  | At conversion: membership of the organization is not asked          | 1 / 15                       | "records known bots, staff and the linked organization’s own members as excluded, with the rule a…"                               |
| A3  | INV-E6: no pre-check before crediting (the unique constraint stays) | 0 / 15                       | Survives, as it should: the unique constraint holds INV-E6 without it (R14 is the converse)                                       |
| A4  | First touch instead of last                                         | 5 / 58                       | "credits a conversion to the last touch within the window, once, under the terms in force, which …", and 4 more                   |
| A5  | The first terms instead of the terms in force                       | 2 / 58                       | "records known bots, staff and the linked organization’s own members as excluded, with the rule a…", and 1 more                   |
| A6  | An arrival’s signature is not checked                               | 2 / 16                       | "records nothing for a forged or altered link, or for a partner whose contract is not in force (P…", and 1 more                   |
| A7  | No bot is recognised                                                | 11 / 58                      | "records known bots, staff and the linked organization’s own members as excluded, with the rule a…", and 10 more                  |
| A8  | At arrival: internal traffic is counted                             | 2 / 58                       | "records known bots, staff and the linked organization’s own members as excluded, with the rule a…", and 1 more                   |
| A9  | At arrival: the organization’s own members are counted              | 2 / 58                       | "records known bots, staff and the linked organization’s own members as excluded, with the rule a…", and 1 more                   |
| A10 | An arrival is recorded for a partner not in force                   | 1 / 15                       | "records nothing for a forged or altered link, or for a partner whose contract is not in force (P…"                               |
| A11 | A token claims past its window                                      | 1 / 15                       | "records an arrival with its partner, campaign, target and instant for the window, and an anonymo…"                               |
| A12 | The report counts every partner’s arrivals                          | 1 / 16                       | "reports to each partner its own arrivals and credits alone, logged, and refuses a partner not in…"                               |
| A13 | The report counts every partner’s conversions                       | 1 / 16                       | "reports to each partner its own arrivals and credits alone, logged, and refuses a partner not in…"                               |
| A14 | A platform-role holder may claim an arrival                         | run 1: 0 / 15; run 2: 1 / 15 | "records known bots, staff and the linked organization’s own members as excluded, with the rule a…"                               |
| A15 | An event takes the whole payload (spread)                           | 9 / 27                       | "records one event for each committed fact of the taxonomy, built from its declared properties al…", and 8 more                   |
| A16 | An event’s id is random, not derived from its fact                  | 3 / 27                       | "records a fact once, however often it is delivered and whatever races, and never in part (ANL-00…", and 2 more                   |
| A17 | The pseudonym is the account id                                     | 1 / 9                        | "records one event for each committed fact of the taxonomy, built from its declared properties al…"                               |
| A18 | Conversions shown whatever the plan’s depth                         | 2 / 9                        | "shows an organization its own figures, each one metric of one transaction type with its written …", and 1 more                   |
| A19 | The scope is not narrowed to the organization asked about           | 1 / 9                        | "never shows one organization another’s figures, and shows an organization’s to its administrator…"                               |
| A20 | No authorization on an organization’s figures                       | 1 / 9                        | "never shows one organization another’s figures, and shows an organization’s to its administrator…"                               |
| A21 | Revenue: reversals not netted                                       | 1 / 9                        | "reports the platform’s revenue from the ledger, per currency and kind, net of reversals, and nev…"                               |
| A22 | Revenue: summed across currencies                                   | 1 / 9                        | "reports the platform’s revenue from the ledger, per currency and kind, net of reversals, and nev…"                               |
| A23 | The target organization’s own member may claim an arrival           | run 2: 1 / 15                | "records known bots, staff and the linked organization’s own members as excluded, with the rule a…"                               |

### Decisions a human might have made differently (slice 5)

Recorded rather than asked, because the run was unattended:

1. **Last touch only** (DEC-21). If the last touch's terms do not count a conversion,
   nobody is credited; an earlier partner never inherits it.
2. **A partner not in force at the conversion earns nothing,** even for an arrival made
   while it was.
3. **Exclusions are applied twice,** at the arrival and at the conversion. The second
   catches someone who joined the organization or gained a platform role in between.
4. **INV-E6 is held by a unique constraint;** the use-case's look first is an optimisation.
5. **The report needs referral tracking on and the contract in force,** not the feed or a
   scope, and is logged in the partner access log.
6. **`earnedCommission` is `null`,** until the product owner decides what an affiliate earns.
7. **No cookie.** The token goes to the frontend, which sends it back once; the notice is
   `[GATE-DPIA]`'s.
8. **A link is not stored.** The signature is the record; revoking a link means ending the
   partner's contract or rotating the signing secret, which voids every link.
9. **Analytics is derived from outbox events alone,** with ids derived from the facts. The
   recorder keeps no state of its own beyond the events and the pseudonyms.
10. **Payment facts are not analytics events.** Money is read from the ledger.
11. **Conversions are shown at the advanced depth only,** withheld with a reason at the
    basic depth.
12. **Nights are counted as accepted,** not as occupancy, which needs a capacity this slice
    does not model.
13. **The lead-to-viewing conversion counts a viewing within 30 days of its lead.**
14. **The period is `[from, until)` in UTC, at most 366 days;** a stay-date metric reads the
    same dates on the property's calendar.
15. **The report's period is optional,** defaulting to the 30 days before tomorrow, so a
    missing period is not a validation error ahead of the key check.
16. **The taxonomy's owners are named "X module",** because the tenant-scoping lint rule
    refuses a string equal to an organization-owned table's name.
17. **Three new error codes:**
    - `REFERRAL_LINK_INVALID` (422, with the rule);
    - `REFERRAL_TERMS_REQUIRED` (409);
    - `REFERRAL_TOKEN_INVALID` (422).

### Not built in slice 5, and owed

- PRT-020's lawful basis and notice, `[GATE-DPIA]`; PRT-021's commission, the product
  owner's.
- ANL-011's booking-money figures, if the product owner keeps them under ADR-0010.
- ANL-014's listing views, response times, occupancy and revenue; ANL-015's agent view.
- ANL-017 and ANL-018, staff and operational dashboards.
- ANL-020's suppression rule, before any benchmark figure.
- ANL-021 and ANL-022, exports.
- ANL-023's retention schedule and purge, `[GATE-LEGAL]`; ANL-025's statutory report.

### Slice 5 migration

`1797400000000-ReferralsAndAnalytics`, hand-written and read line by line. Applied four ways on
a scratch database, `pmtp_p8s4_scratch`, with Redis index 9:

| Step                                       | What was done                                                                                                         | Result                                                                                                                                                                                                         |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Fresh                                   | Every migration from an empty schema; the subscriptions e2e run then populated it, and it triggers no analytics event | 37 migrations, the last `ReferralsAndAnalytics1797400000000`; the 5 new tables and 4 functions; 5 users, 2 organizations, a subscription, an invoice and 79 audit events; no referral or analytics record      |
| 2. Revert over it, with no slice 5 record  | `migration:revert`, exit 0                                                                                            | The 5 tables and 4 functions gone; 36 migrations, the last `Partners1797300000000`; every count above unchanged                                                                                                |
| 3. Apply again over the populated database | `migration:run`, exit 0, one migration applied                                                                        | The tables and functions back; every count unchanged                                                                                                                                                           |
| 4. Revert with records                     | The referrals e2e run left one version of referral terms, two arrivals and two analytics events                       | Refused as a whole: `Cannot revert ReferralsAndAnalytics1797400000000 while referral or analytics records exist`. The records, the 5 tables, the 4 functions and all 37 migrations were still there afterwards |

The first attempt populated step 1 with the partners e2e run. That run publishes a listing,
which analytics records, so step 2's revert was refused, as the migration's down step
requires while any record exists. Step 1 now uses a run that triggers no analytics event,
and the refusal is shown where it belongs, in step 4.

### Slice 5 recorded runs

Every run used this session's own databases, never the default test database:

- `pmtp_p8s2_test` with Redis index 7, for the branch;
- `pmtp_p8s4wt_test` with Redis index 8, for the scratch worktree and the mutation run;
- a scratch `pmtp_p8s4_scratch` with Redis index 9, for the migration check and the
  worktree's e2e run.

The slice was built in the scratch worktree while slice 4's CI ran, and copied to the
branch once slice 4 was merged. The files under mutation were copied from the run's
pristine backups, and every copied file was compared byte for byte.

| Run                                                                       | Result                                                                                                                                                                                                                | Cause and fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typecheck and lint, first runs                                            | the configuration's type lacked the referral settings; a refusal that did not narrow its type; a branded id in a spec; owner names equal to table names; an unnecessary assertion; a type-only import                 | Fixed in the code, none suppressed. The taxonomy's owners are named "X module" (decision 16)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `referrals.spec.ts`, first run                                            | 3 of 14 failed                                                                                                                                                                                                        | Three faults in the tests. Two compared with `START`, though issuing terms and a link signs a staff member in, which moves the test clock: they read the arrival's own instant. The third sent "no user agent" as a browser, because the helper's default parameter replaced `undefined`: the helper now takes `null` for none                                                                                                                                                                                                                                                                    |
| `referrals.spec.ts`, second run                                           | 1 failed: the agency's own agent could not enquire about the agency's listing                                                                                                                                         | The test asked for a conversion the platform forbids. Self-referral and internal traffic at the conversion are now proven on paths the application allows, each beside a credited control (PRT-022 above)                                                                                                                                                                                                                                                                                                                                                                                         |
| `referrals.spec.ts`, third run                                            | 1 failed: "a platform role needs an active second factor"                                                                                                                                                             | The visitor given a platform role is enrolled in a second factor first, as any staff member is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `referrals.spec.ts`, fourth run                                           | 14 of 14                                                                                                                                                                                                              | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ANL-005's pins, first run                                                 | failed against placeholder pins, as intended                                                                                                                                                                          | The digests of the eight schemas as released in this slice are pinned                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `analytics-taxonomy.spec.ts` and `analytics-boundary.spec.ts`             | 23 of 23                                                                                                                                                                                                              | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Full integration suite, scratch worktree                                  | 1,172 of 1,172 in 65 files                                                                                                                                                                                            | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Full e2e suite, scratch worktree                                          | 336 of 336 in 38 files                                                                                                                                                                                                | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| The constraints against the tests, read while planning the mutation run   | nine constraints had no test naming them; two tests could not catch a lost tenancy narrowing or a sum across currencies                                                                                               | Direct tests for the seven constraints an insert can reach. An administrator of two organizations, and one fee kind posted in two currencies. The other two constraints sit behind the trigger: see the mutation run                                                                                                                                                                                                                                                                                                                                                                              |
| `referrals.spec.ts` and `analytics.spec.ts`, strengthened                 | 24 of 24                                                                                                                                                                                                              | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Mutation run 1, recorded above                                            | 51 mutations; R23, R24, A3 and A14 survive                                                                                                                                                                            | R23, R24 and A3 by design; a test added for A14                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Mutation run 2, A14 and the new A23                                       | both caught; every restore byte for byte                                                                                                                                                                              | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Migration, first attempt                                                  | step 2's revert refused                                                                                                                                                                                               | Correctly: the partners e2e run had left an analytics event. Step 1 now uses a run that triggers none (above)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Migration, four ways                                                      | as recorded above                                                                                                                                                                                                     | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `pnpm docs:api`                                                           | exit 0                                                                                                                                                                                                                | The OpenAPI document and the Postman collection (34 folders, 295 requests) are regenerated in the same commit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Full run on the branch: lint, typecheck, build, every suite               | all pass: unit 2,359 of 2,359 in 81 files; integration 1,173 of 1,173 in 65 files; e2e 336 of 336 in 38 files; realtime 6 of 6                                                                                        | The claim test that catches A14 was added after this run, inside an existing test; `referrals.spec.ts` with it passed 15 of 15 on the branch                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `pnpm format:check`                                                       | fails on three files only, none of them this slice's                                                                                                                                                                  | The untracked `docs/testing/` files, which are not this session's work and are not committed. CI checks a clean checkout without them                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Final check, after the evidence and the claim test, every new file staged | format fails on the same three untracked files only; lint clean; unit 2,359 of 2,359 in 81 files                                                                                                                      | Staged first, because the INV-E5 scan reads tracked files, so the two new documents were scanned too                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| CI run 49468323279, the pull request's first                              | Tests passed in 24 minutes 49 seconds, as did the contract, lint and latency checks. The secret scan failed: gitleaks' `generic-api-key` rule flagged the new `REFERRAL_SIGNING_SECRET` placeholder in `.env.example` | A false positive, but the check is the gate. The rule exempts a value of letters and dashes, and this placeholder held digits. It is now `replace-me-with-a-fourth-48-byte-random-string`, in the wording of the access-token and MFA placeholders, and the spec's production refusal tests that value. Production still refuses it, since it starts `replace-me`. gitleaks 8.24.3, the version CI runs, and 8.28.0 and 8.30.1 pass it and still flag the old value. No allowlist entry was added. The commit was amended and force-pushed, because the scan reads every commit of a pull request |

## Phase 8's close: three subscription rules (2026-12-15)

Branch `feat/subscriptions-phase8-close`, migration
`1797500000000-SubscriptionEndingsAndPauses`. The product owner answered slice 3's three
questions on 2026-12-15, and the answers are recorded in ADR-0010's "Settled after
acceptance":

- an upgrade takes effect at once, as listing fees do;
- a lost dispute ends the month it paid for, as FEE-019 does for a listing fee;
- dunning stops while fee collection is off.

This section is the evidence for all three. The
[close against the specification](#phase-8-closed-against-the-specification-on-2026-12-15)
follows it.

**The first rule was replaced later on 2026-12-15.** An upgrade is now in force at once
and priced from the next invoice, with no fresh month. This section records the close as
it was built. [The follow-ups](#follow-ups-to-the-close-later-on-2026-12-15) record what changed, and answer
the three questions this section put to the product owner.

### Read this first: the three rules before production

- **Nothing here reaches production before `[GATE-PSP]`.** Nobody can subscribe, change
  plan or pay while fee collection is off (`SUBSCRIPTION_BILLING_OFF`). So no organization
  meets these rules until a payment provider is contracted, and every choice below can
  still be changed at no cost to anyone.
- **An upgrade gives up any month already paid for in advance.**
  - An upgrade ends today every month that still covers a date from today on, by a row
    beside it, and starts a fresh month at the new price.
  - The product owner said "no refund of the old period's remainder". The rule built
    goes further:
    - a month paid in advance is ended before it begins, and is not refunded either;
    - so an organization that pays its renewal on 30 May and upgrades the same day pays
      for June twice.
  - The alternative, crediting the month paid in advance, needs a credit the platform
    does not have. **This is the product owner's to confirm.** The frontend should warn
    before an upgrade while a month is paid in advance.
  - **Answered later on 2026-12-15.** An upgrade now keeps a month paid in advance,
    which runs out on the better plan. See [the follow-ups](#an-upgrade-is-in-force-at-once-and-priced-from-the-next-invoice-ads-021-to-ads-023-ads-025).
- **An upgrade never paid ends the subscription 14 days after it.** The fresh month runs
  the dunning sequence from the day of the upgrade, as any unpaid month does.
  - The remainder of the month the organization had paid for is not restored.
  - Meanwhile the new version is granted, before it is paid, because ADS-024 removes
    entitlement only after the sequence completes.
  - The alternative, falling back to the old version's cover, would keep a month the
    upgrade had ended. **This is the product owner's to confirm.**
  - **Answered later on 2026-12-15.** An upgrade no longer creates an invoice, so this
    no longer arises.
- **"Dearer per month" decides what an upgrade is, by price alone.**
  - A version that grants more at the same price is not an upgrade: it waits for the
    next month.
  - A dearer version that grants less is one, and takes effect at once.
  - Plans are priced by what they grant, so the two should rarely differ, but nothing
    enforces it.
- **A chargeback ends the entitlements at once, with no dunning.** ADS-024's grace is for
  a charge that failed. A charge that succeeded and was taken back has none, as a
  listing fee's has none.
  - A subscription with no later month paid for lapses at once.
  - It is never revived: the notice gives the route to subscribe again.
- **A chargeback of the month in force, while the next month is already paid for, leaves
  a gap.**
  - Nothing is held until the next month begins, and an upgrade is refused in the gap
    (`SUBSCRIPTION_STATE_INVALID`).
  - The gap is not invoiced. FEE-021 invoices a listing for the dates a chargeback
    uncovers, but a subscription owes nothing for a stretch in which it held nothing.
  - **This differs from listing fees, and is the product owner's to confirm.**
  - **Confirmed later on 2026-12-15, as deliberate.** The reason stands
    [beside the behaviour](#why-the-gap-is-not-invoiced), and in
    [the follow-ups](#why-a-subscriptions-chargeback-gap-is-not-invoiced-ads-023-fee-019-beside-fee-021).
    Do not make subscriptions follow FEE-021.
- **Switching `FEATURE_PAYMENTS` off is now safe for live subscriptions.**
  - The subscription billing job records the pause at its next run, within a minute.
  - From then on the dunning clock stands still, and no invoice or step is written.
  - When collection is back on, the clock resumes where it stopped.
  - The pause is recorded only by the billing job, which runs where `APP_ROLE` runs jobs.
    A deployment that switches collection off with no job running keeps the clock
    going.
- **Listing fees still have FEE-017's corner.** Switching payments off while a fee is
  scheduled would still withdraw every covered listing a month later. The product owner
  was asked about subscriptions only, so listing fees were not changed.
  **Pausing listing-fee lapses the same way is the product owner's to decide.**
  - **Decided later on 2026-12-15: listing fees pause too.** Phase 7's evidence records
    it, under "Listing fees pause while fee collection is off". The lapse, billing and
    reminder jobs now record the pause as well.

### An upgrade takes effect at once (ADS-021, ADS-023, ADS-025)

**Replaced later on 2026-12-15.** This is the rule the close built. The product owner
replaced it the same day: an upgrade is in force at once and priced from the next
invoice, with no fresh month. See [the follow-ups](#an-upgrade-is-in-force-at-once-and-priced-from-the-next-invoice-ads-021-to-ads-023-ads-025). This
subsection stays as the record of what was built, and of why it changed.

A plan change to a version **dearer per month**, in the billing currency, is an upgrade.
Any other version, the same price or cheaper, still applies from the next month, as
before (ADS-022). An upgrade, in one transaction under the subscription's row lock:

- **ends every month that still covers a date from today on, today.**
  - Each ending is a row of its own in `subscription_period_endings`, naming the
    period, the day, the version upgraded to, who and when.
  - No period's row is edited.
  - A month paid in advance is ended before it begins.
- **voids the open invoice** as `replaced`, if there is one.
- **moves the subscription to the new version** and clears any scheduled change.
  - It audits `SubscriptionChanged` with `upgrade: true`, the versions, the day and the
    periods ended.
- **issues a fresh invoice** for a month from today, at the new version's full price,
  due today.

What follows:

- **The new version is in force from this request**, because entitlements are read on
  every request (ADS-021).
- **Until the fresh month is paid, its dunning sequence runs from today**, as for any
  unpaid month. So the standing reads `dunning`, and `lapsesOn` is 14 days on.
- **Paid, the fresh month covers from today, and renews from its own end**, at the new
  version.

Some cases differ:

| Case                                           | What happens                                                                                                                                        |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| In the dunning sequence of an unpaid month     | Nothing covers today, so nothing is ended. The month is repriced from its own first day, and its clock runs on: no reset, and no step written twice |
| On the first day of a month paid in advance    | That month is ended before it begins, and the fresh month takes its dates                                                                           |
| From a trial                                   | The trial ends today, and the fresh month starts at the full price                                                                                  |
| While pending or cancelling                    | Refused `SUBSCRIPTION_STATE_INVALID`, as every plan change was                                                                                      |
| In a gap a chargeback left before a paid month | Refused `SUBSCRIPTION_STATE_INVALID`: there is no month in force to upgrade                                                                         |
| While fee collection is off                    | Refused `SUBSCRIPTION_BILLING_OFF`, as every plan change was                                                                                        |

**The database holds it.** What a period still covers is its dates up to the earlier of
its ending and its chargeback (`pmtp_subscription_period_live`).

- Every rule that read a period's dates now reads what it still covers:
  - the cover's end (`pmtp_subscription_cover_end`), which is also the day of the latest
    upgrade if that is later;
  - `subscription_periods_contiguous` and `subscription_periods_no_overlap`;
  - `subscription_invoices_next_period` and `subscription_invoices_one_per_period`.
- **The last two rules could not stay declarative.** An exclusion constraint and a
  partial unique index cannot look at another table. So `_no_overlap` and
  `_one_per_period` moved into the period and invoice guards, under the subscription's
  row lock, with their names and their error codes (23P01, 23505). FEE-019 and FEE-021
  did the same for listing fees.
- **The endings' own rules:**
  - an ending shortens a period of its own subscription (`_shorten`);
  - it is only for a live subscription's upgrade to a dearer version (`_from_upgrade`);
  - it is written once per period (`_once`), and never changed (`_immutable`);
  - at commit, the subscription stands at the version it was upgraded to (`_upgraded`,
    deferred).

### A lost dispute ends the month it paid for (FEE-019, extended to subscriptions)

**When it applies.** A `dispute.lost` event, for the invoice's exact total, on an invoice
not void, with no win reported before it. Applying it takes one transaction under the
subscription's lock:

- the event is recorded `charged_back`;
- `subscription_chargebacks` records it, ending the month the payment bought:
  - from today, or before the month began if it has not begun;
  - no period's row is touched;
- the invoice's `subscription_paid` posting is reversed, once, if it was paid. A
  reversal is keyed by the posting it reverses, so it can happen only once;
- it is audited (`subscription_invoice.charged_back`), and the organization is told
  (`subscription_charged_back`, with the restore route);
- the subscription is settled. With no later month paid for, it lapses at once.

**The database holds it.**

- A chargeback must be the lost dispute's, for its invoice and amount
  (`subscription_chargebacks_from_lost_dispute`).
- There is one per invoice and one per event (`_once_per_invoice`, `_once_per_event`).
- Its amount is positive, and it never changes (`_amount_positive`, `_immutable`).
- **At commit, a paid invoice with a chargeback must have its payment reversed**
  (`subscription_chargebacks_reversed`, deferred, on both tables, under the invoice's
  row lock). This holds whichever of the payment and the chargeback commits first.

| Case                                                                              | What happens                                                                                                                                              |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The month in force                                                                | Ended today, the renewal invoice voided `lapsed`, the subscription lapsed at once with no dunning, the organization told                                  |
| A month paid in advance                                                           | Ended before it begins. The month in force runs to its end; then the job invoices that month again, and the subscription lapses at once unless it is paid |
| A month already over                                                              | Only the payment is reversed. The notice says nothing else changed                                                                                        |
| A month an upgrade had already ended                                              | Only the payment is reversed: the upgrade's ending still decides where the month stops, and the fresh month runs on. The notice names the upgrade's day   |
| The month in force, with the next already paid                                    | Nothing is held until the next begins, the standing reads `none`, an upgrade is refused, and the subscription resumes when the paid month begins          |
| Delivered before its payment                                                      | The payment still pays the invoice, and is reversed in the same transaction; its month covers nothing from the chargeback's day                           |
| Delivered twice, or reported after                                                | Applied once. A later report is recorded, and goes to finance only if it says the dispute was won                                                         |
| Opened, won, lost after a win, lost for another amount, or lost on a void invoice | Nothing moves. Each goes to finance as `subscription_dispute`                                                                                             |

#### Why the gap is not invoiced

Recorded by the product owner later on 2026-12-15, beside the behaviour it explains.
Subscriptions follow FEE-019, but deliberately do not follow FEE-021. A chargeback of the
month in force, while the next month is already paid for, leaves a gap, and the gap is
not invoiced.

- **A listing fee's gap matters.** An uncovered listing goes dark, and the platform is
  owed for something that was published.
- **A subscription is capability over time.** When a chargeback ends it, the capability
  stops, and a returning customer starts a new period from then.
- **There is nothing to invoice for weeks nobody had access during.**

Read without this reason, the difference looks like the inconsistency the product owner
asked to be fixed at this close, when subscriptions were made to follow FEE-019. It is
not one. **Do not make subscriptions follow FEE-021.**

### Dunning stops while fee collection is off (ADS-024, FEE-017)

**The record.** `fee_collection_pauses` records each stretch of time during which
`FEATURE_PAYMENTS` was off.

- The subscription billing job writes it as the first thing in every run:
  - with collection off, it opens a pause, unless one is open;
  - with collection on, it closes the open one.
- Workers that see the switch at the same moment open one pause and close it once. The
  database decides that (`fee_collection_pauses_no_overlap`, `_one_open`), not a lock.
- A pause starts open, is closed once, and is never edited or deleted (`_ordered`,
  `_closed_once`, `_immutable`).
- A boot records nothing. Every test boots an application, and so does the documentation
  build, and neither is a deployment that starts or stops collecting.

**The clock.** `pmtp_dunning_clock_reaches(from, days, at)` counts only the time
collection was on, to the second. A pause still open is taken to end at `at`, so while
collection is off every answer reads "if it resumed now". Every date in the sequence
comes from it:

- the instant the entitlements end;
- the day each step falls due;
- a pending subscription's never-paid end;
- the view's `lapsesOn`.

The database's entitlement function and the job read it through one function,
`pmtp_subscription_cover`.

**While collection is off, the job only settles.**

- It ends a cancelled subscription when its cover ends, as before.
- It lapses one whose sequence had completed.
- It invoices nothing, writes no step and tells nobody to pay, because nothing can be
  paid.
- `GET …/subscription` shows `dunning.paused: true`.

**When collection resumes, the clock resumes without resetting.** Each step and the end
come later by exactly the time collection was off.

- The test's subscription:
  - its cover ended on 3 June;
  - collection was off from 5 June, noon, to 20 June, noon;
  - the steps fall due on 3, 21 and 25 June, and the entitlements end on 2 July.
- Without the pause they would have been 3, 6 and 10 June, and 17 June.
- A reset at the resume would have ended them on 4 July, noon.

**A subscription already past day 14 when collection stops is not revived.** The clock
never runs backwards, and a pause that starts after the sequence completed changes
nothing about it.

**A month paid after a pause is charged in full, on purpose** (the product owner,
2026-12-16; ADR-0010). It is dated from the cover's end, as every month in dunning is, so
a subscriber who pays once collection resumes pays for the days it held its entitlements
while collection was off. Phase 7 does not invoice an overdue listing's days, and the two
do not contradict each other. Read them together, and never make one match the other:

> The platform does not raise new charges for its own outage, and it does not discount a
> month a customer received in full.

- The listing case was an extra invoice raised after the fact for outage days.
- The subscription case is an ordinary month that happens to overlap one.
- Phase 7's evidence carries the same sentence beside the listing behaviour, under "Why
  an overdue listing's days are not invoiced".

### The contract

The shape changes only by addition:

- `SubscriptionDunningView.paused`;
- the notice kind `subscription_charged_back`, whose details carry `endsOn`, and
  `upgradedOn` where an upgrade had already ended the month;
- the audit action `subscription_invoice.charged_back`.

Four meanings change, and the frontend must know them:

- **`nextPlanVersionId` naming a dearer version takes effect at once.**
  - The response shows the new version as `plan`, `nextPlan` as `null`, the fresh
    invoice as `openInvoiceId`, and the standing as `dunning` until it is paid.
  - `PATCH …/subscription` under the same `Idempotency-Key` replays the answer and starts
    no second month.
- **`coveredUntil` can move back,** to the day of an upgrade or a chargeback.
- **A live subscription can read `standing: none`,** in a gap a chargeback left before a
  month already paid for.
- **`dunning.invoiceId` is `null`** while collection is off before the month is invoiced.
  The field was already nullable.

The next release must say so in its notes. No route was added or removed.

**The first two meanings changed again later on 2026-12-15, before any release.** An
upgrade no longer starts a fresh month or moves `coveredUntil`. The release note must
describe [the final rule](#an-upgrade-is-in-force-at-once-and-priced-from-the-next-invoice-ads-021-to-ads-023-ads-025), not this one.

### Proof

`test/integration/subscription-endings.spec.ts` holds 34 tests, all passing.

| Group                    | Tests | What they prove                                                                                                                                                                                                                                                                                                               |
| ------------------------ | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Upgrades                 | 8     | Every case in the table above. Two concurrency tests: an upgrade racing the payment of the month it would replace, and three upgrades at once                                                                                                                                                                                 |
| Chargebacks              | 14    | Every case in the table above. The payment and its chargeback forced in both orders, and forced at commit against a chargeback written raw, without the lock or the reversal, which `subscription_chargebacks_reversed` refuses. Ten free-running rounds of payment against chargeback, and six of upgrade against chargeback |
| The database, on its own | 5     | Every chargeback, ending and pause guard written past the use-cases. The cover read from what each period still covers. The migration's `down` refusing by name                                                                                                                                                               |
| Dunning paused           | 7     | Stopped and resumed without reset; no revival; a pending subscription's 14 days; cancellation unaffected; nothing invoiced or told while off; concurrent workers opening one pause; the pause guards                                                                                                                          |

**The concurrent rounds went both ways**, so each order was exercised:

| Race                                                     | Rounds | One way                       | The other                  |
| -------------------------------------------------------- | ------ | ----------------------------- | -------------------------- |
| An upgrade and the payment of the month it would replace | 6      | the payment first: 3          | the upgrade first: 3       |
| A payment and its chargeback, free-running               | 10     | reversed by the chargeback: 5 | reversed by the payment: 5 |
| An upgrade and a chargeback of the month in force        | 6      | the chargeback first: 3       | the upgrade first: 3       |

**`test/e2e/subscriptions.e2e-spec.ts` covers the rules over HTTP:**

- an upgrade under a key, and its replay;
- `dunning.paused`, and the end moving later by the day collection was off;
- the resume, the payment, and a cheaper version waiting for the next month.

**Three earlier tests asserted the rules the product owner overruled, and now assert the
new ones.** None was loosened: each asserts the opposite outcome, and more than before.

| Test                                                 | Asserted                                               | Now asserts                                                                                                                                          |
| ---------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `subscriptions.spec.ts`, the reconciliation test     | a lost dispute queued for finance, the months standing | a lost dispute is a chargeback: the payment reversed, the month ended beside its unedited row, the subscription lapsed, and still no listing touched |
| `subscriptions.spec.ts`, "Back up"                   | an upgrade waiting for the next month                  | the upgrade in force at once, delivery resuming at once, the fresh month invoiced, the ending recorded, and the periods unedited                     |
| `subscription-seats.spec.ts`, the upgrade on 10 June | the extra seats waiting for the next month             | the seats granted at once, and kept once the fresh month is paid                                                                                     |

`subscriptions.spec.ts` lists every database function whose source names a subscription
or an entitlement. The list now includes this migration's eight such functions. Its check
that no trigger on a supply table calls one is unchanged.

### Decisions a human might have made differently

- **An upgrade gives up a month paid in advance, and an unpaid upgrade lapses 14 days
  after it.** Both are in "Read this first", for the product owner to confirm.
  - **Answered later on 2026-12-15.** The rule was replaced, and neither arises now. See
    [the follow-ups](#an-upgrade-is-in-force-at-once-and-priced-from-the-next-invoice-ads-021-to-ads-023-ads-025).
- **An upgrade is decided by the monthly price alone**, not by what the version grants.
  It is in "Read this first".
- **The upgraded version is granted before it is paid**, through the fresh month's dunning
  sequence. That is ADS-024's rule for any unpaid month, and it already applied to a
  version scheduled for the next month.
- **A chargeback has no dunning grace, and the gap it leaves before a paid month is not
  invoiced.** FEE-021 invoices a listing's gap; a subscription owes nothing for a
  stretch in which it held nothing. Both are in "Read this first".
  - **Confirmed later on 2026-12-15, as deliberate,** with the reason
    [beside the behaviour](#why-the-gap-is-not-invoiced).
- **The dunning steps are written once per month, not once per invoice.** An invoice that
  replaces another for the same month takes over its sequence, so an upgrade or a
  scheduled change never repeats a notice or restarts the clock.
- **A step falls due when the clock reaches it, and day 0 is the month's first day.**
  - A day-0 step written after a pause still carries the month's first day as its due
    date, because the clock reaches day 0 at once.
  - It is written, and its notice sent, when collection resumes.
- **One pause record for the platform, not one per subscription.** `FEATURE_PAYMENTS` is
  one switch, so the record of it is one timeline.
- **The pause is observed by the job, not at boot.** A switch is recorded within one
  tick, and up to a minute of the clock may run between the switch and the record.

### An independent review, and what came of it

Before the commit, a second reader went through the diff, the migration and the
listing-fee originals, without running anything. It found no correctness fault in the
locking, the reversals, the clock or the migration. It raised six points:

| Point                                                                                                                                                                                                | Outcome                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A chargeback of a month an upgrade had already ended told the organization that the month "stopped covering" on the chargeback's day, "and the entitlements it gave ended with it". Neither was true | **Fixed.** The chargeback reads the month's ending first. The notice now says the upgrade had already ended the month and only the payment was reversed, and its details carry `upgradedOn` beside `endsOn`. A new test proves it, with the fresh month running on and paid afterwards. The chargeback's own row and its reversal were already right                                                                                                                                                                                                                                                                                                       |
| An unpaid upgrade holds the dearer version for up to 14 days                                                                                                                                         | Already in "Read this first", for the product owner                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| The entitlement function is heavier, and ad delivery calls it once for each active campaign at a placement                                                                                           | **Measured, not changed.** 2,000 calls took 97 ms against 14 ms for the earlier function, about 0.05 ms a call. At 1,000 active campaigns for one placement that is about 50 ms a promoted read. The latency test seeds no campaigns, so CI would not see it. Owed before advertising runs at scale: read entitlements once per organization in that query, and measure it. Production has no advertising until `[GATE-PSP]`. **Done later on 2026-12-15:** ad delivery now reads entitlements once per organization per request, measured before and after in [the follow-ups](#ad-delivery-reads-each-advertisers-entitlements-once-per-request-ads-021) |
| During a rolling deploy that switches `FEATURE_PAYMENTS`, nodes with different values can open and close pauses in turn                                                                              | Accepted. Each record is a stretch a node observed, so the clock stays consistent with what the nodes saw, and a deploy lasts minutes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| A dunning notice written before a pause names the lapse day as it stood then                                                                                                                         | Accepted. A pause only moves the day later, and the API's `dunning.lapsesOn` is always current                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| A chargeback of an invoice still unpaid leaves it payable, and a payment arriving later is reversed in its own transaction                                                                           | Accepted: FEE-019's behaviour for a listing fee, kept the same                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

### Migration `1797500000000-SubscriptionEndingsAndPauses`

Hand-written, forward-only, and reviewed line by line. It adds:

- `subscription_chargebacks`, `subscription_period_endings` and `fee_collection_pauses`,
  each with its guard trigger, and every foreign key indexed;
- the deferred checks `subscription_chargebacks_reversed`, on both tables, and
  `subscription_period_endings_upgraded`;
- `pmtp_subscription_period_live`, `pmtp_subscription_live_periods`,
  `pmtp_subscription_cover_end`, `pmtp_dunning_clock_reaches` and
  `pmtp_subscription_cover`;
- `pmtp_organization_entitlements`, rewritten with the same signature, reading the cover
  through `pmtp_subscription_cover`;
- the outcome `charged_back` for a subscription payment event, and the notice kind
  `subscription_charged_back`.

It moves `subscription_periods_no_overlap` and `subscription_invoices_one_per_period` into
their tables' guards, keeping their names and error codes.

**Its `down` refuses while any record the earlier schema cannot hold exists, and names
each kind:** chargebacks, period endings, collection pauses, charged-back events and
chargeback notices.

- It refuses rather than failing on a check, and drops nothing.
- A second invoice for a month, and periods whose dates overlap, exist only beside an
  ending or a chargeback. So the earlier index and exclusion constraint can be restored
  whenever those counts are zero.

**Applied to a fresh database and to a populated one, on 2026-12-15.** One scratch
database, through the migration CLI and the e2e global setup:

| Step                                                                                    | Result                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0. Fresh, on an empty database                                                          | All 38 migrations applied, exit 0                                                                                                                                                                                                                                                       |
| 1. Fresh again, then populated over HTTP by a paid subscription, cancelled at its end   | 4 users, 2 organizations, 1 subscription, 1 invoice, 1 period, 1 payment event, 1 ledger posting and 74 audit events. The 3 tables and 11 functions are present, and the earlier exclusion constraint and unique index are gone. The entitlements read `paid`, covered until 2027-06-03 |
| 2. Reverted over that data                                                              | Exit 0. Every count unchanged. The tables and functions gone, `subscription_periods_no_overlap` and `subscription_invoices_one_per_period` restored, and the earlier entitlement function giving the same answer                                                                        |
| 3. Applied again over the same data                                                     | Exit 0, one migration applied, every count and the answer unchanged                                                                                                                                                                                                                     |
| 4. Populated by the e2e upgrade test, which leaves an ending and a pause, then reverted | Refused: "Cannot revert SubscriptionEndingsAndPauses1797500000000 while it holds records the earlier schema cannot: 1 period ending(s), 1 collection pause(s)." Nothing dropped: every count, table and function unchanged, and 38 migrations still applied                             |

CI's "Migrations are reversible" step reverts and applies it again on an empty database.

### Mutation run

Every guard the migration adds, and every application rule the three rules rest on, was
removed or changed one at a time. The specs that prove it ran against each change, and
the file was then restored from a pristine backup and compared byte for byte.

- **The script** is `mutate6.py`. It ran in a scratch worktree holding the branch's
  code, on `pmtp_p8s4wt_test` and Redis database 8.
- **A run stops at its first failing test.** A survivor runs again against all five
  subscription specs, without stopping.
- **A run that Postgres restarted under is run again, not counted.** This machine's
  database restarted under load during the integration suite (see the recorded runs).
  None of these runs needed it.
- **The baseline came first in both runs.** Every spec passed unmutated before any
  mutation was counted.

**Run 1, 59 mutations: 54 caught, and 5 survived by design.** Each survivor is a second
line of defence, standing behind a guard that refuses the same row first:

- D7, `_once_per_event`, behind `_once_per_invoice`;
- D8, `_amount_positive`, behind `_from_lost_dispute`;
- D24, `fee_collection_pauses_one_open`, behind `_no_overlap`;
- D32, the periods' `no_overlap`, behind `_contiguous`;
- D10, the invoice-side `_reversed` check, which the use-cases never reach: they always
  reverse a payment that arrives after its chargeback, in its own transaction.

Each survived again against all five specs, 66 tests.

**D10 is not dead: it is what catches A1.**

- A1 removes the reversal of a payment that arrives after its chargeback. D10's check
  then refuses that payment at commit, and the test fails on the refusal.
- A1+D10 removes both. The payment then stands unreversed, and the same test fails on
  the ledger instead.

As FEE-019's proof showed for listing fees, the database holds INV-B even when the
application forgets.

**A13 and A21 hold ADS-024's "once per month".** An upgrade in the sequence of an unpaid
month neither repeats a step nor hides the steps already taken.

**Run 2, after the independent review's fix.** The fix changed `subscription-payments.ts`,
the notice's text and its payload type, and added one test. So every mutation of
`subscription-payments.ts` ran again against the final code. That included the new A22,
which removes the fix.

- All ten were caught.
- The five survivors survived again against all five specs, now 67 tests.

Nothing else changed between the runs.

| ID     | Removed or changed                                                                                         | Failed / run                 | Caught by                                                                                                                                                                                                                                                                                   |
| ------ | ---------------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1     | Chargebacks: changeable and deletable (drop _immutable)                                                    | 1 / 22                       | "refuses a chargeback that is not a lost dispute’s for its invoice and amount, a second for an…"                                                                                                                                                                                            |
| D2     | Chargebacks: drop _from_lost_dispute                                                                       | 1 / 22                       | "refuses a chargeback that is not a lost dispute’s for its invoice and amount, a second for an…"                                                                                                                                                                                            |
| D3     | Chargebacks: from any event of its invoice (type and outcome unchecked)                                    | 1 / 22                       | "refuses a chargeback that is not a lost dispute’s for its invoice and amount, a second for an…"                                                                                                                                                                                            |
| D4     | Chargebacks: for any amount                                                                                | 1 / 22                       | "refuses a chargeback that is not a lost dispute’s for its invoice and amount, a second for an…"                                                                                                                                                                                            |
| D5     | Chargebacks: for another subscription                                                                      | 1 / 22                       | "refuses a chargeback that is not a lost dispute’s for its invoice and amount, a second for an…"                                                                                                                                                                                            |
| D6     | Chargebacks: drop _once_per_invoice                                                                        | 1 / 22                       | "refuses a chargeback that is not a lost dispute’s for its invoice and amount, a second for an…"                                                                                                                                                                                            |
| D7     | Chargebacks: drop _once_per_event (expected to stand behind _once_per_invoice)                             | 0 / 33                       | Survives, as expected: a lost dispute names one invoice, so a second chargeback from one event is a second for that invoice, which `_once_per_invoice` refuses first. Then run 1: 0 / 66 across the five specs and run 2: 0 / 67 across the five specs                                      |
| D8     | Chargebacks: drop _amount_positive (expected to stand behind _from_lost_dispute)                           | 0 / 33                       | Survives, as expected: `_from_lost_dispute` requires the amount of a lost dispute for the invoice’s whole total, which is positive, so no other amount reaches this CHECK. Then run 1: 0 / 66 across the five specs and run 2: 0 / 67 across the five specs                                 |
| D9     | Chargebacks: drop the deferred _reversed check on the chargeback                                           | 1 / 19                       | "forced at commit, the payment first and a chargeback written blind to it: the chargeback waits…"                                                                                                                                                                                           |
| D10    | Chargebacks: drop the deferred _reversed check on the invoice (expected unreachable through the use-cases) | 0 / 33                       | Survives the use-cases, as expected: a payment after its chargeback is always reversed in its own transaction. It is what catches A1: with the reversal removed, this check refuses the payment at commit. Then run 1: 0 / 66 across the five specs and run 2: 0 / 67 across the five specs |
| D11    | Endings: changeable and deletable (drop _immutable)                                                        | 1 / 9                        | "of the month in force: reverses the payment once, ends the month today beside its row, voids t…"                                                                                                                                                                                           |
| D12    | Endings: drop _shorten                                                                                     | 1 / 24                       | "refuses an ending that does not shorten a period of its own subscription, one not for a dearer…"                                                                                                                                                                                           |
| D13    | Endings: _shorten without the date (an ending may keep or lengthen a period)                               | 1 / 24                       | "refuses an ending that does not shorten a period of its own subscription, one not for a dearer…"                                                                                                                                                                                           |
| D14    | Endings: drop _from_upgrade                                                                                | 1 / 24                       | "refuses an ending that does not shorten a period of its own subscription, one not for a dearer…"                                                                                                                                                                                           |
| D15    | Endings: _from_upgrade accepts a version at the same price                                                 | 1 / 24                       | "refuses an ending that does not shorten a period of its own subscription, one not for a dearer…"                                                                                                                                                                                           |
| D16    | Endings: drop _once                                                                                        | 1 / 24                       | "refuses an ending that does not shorten a period of its own subscription, one not for a dearer…"                                                                                                                                                                                           |
| D17    | Endings: drop the deferred _upgraded check                                                                 | 1 / 24                       | "refuses an ending that does not shorten a period of its own subscription, one not for a dearer…"                                                                                                                                                                                           |
| D18    | Live periods: a chargeback ends nothing                                                                    | 1 / 9                        | "of the month in force: reverses the payment once, ends the month today beside its row, voids t…"                                                                                                                                                                                           |
| D19    | Live periods: an upgrade’s ending ends nothing                                                             | 1 / 1                        | "ends the month in force today by a record beside it, invoices a fresh month at the full price…"                                                                                                                                                                                            |
| D20    | Cover end: never the latest upgrade’s day                                                                  | 1 / 13                       | "of the month in force while the next is paid: nothing is held until the next begins, an upgrad…"                                                                                                                                                                                           |
| D21    | Cover end: from the dates granted, as before the change                                                    | 1 / 1                        | "ends the month in force today by a record beside it, invoices a fresh month at the full price…"                                                                                                                                                                                            |
| D22    | Pauses: drop _ordered                                                                                      | 1 / 33                       | "keeps the record of when collection was off, in the database"                                                                                                                                                                                                                              |
| D23    | Pauses: drop _no_overlap                                                                                   | 1 / 33                       | "keeps the record of when collection was off, in the database"                                                                                                                                                                                                                              |
| D24    | Pauses: drop _one_open (expected to stand behind _no_overlap)                                              | 0 / 33                       | Survives, as expected: two open pauses overlap, and `fee_collection_pauses_no_overlap` refuses the second first. Then run 1: 0 / 66 across the five specs and run 2: 0 / 67 across the five specs                                                                                           |
| D25    | Pauses: deletable                                                                                          | 1 / 33                       | "keeps the record of when collection was off, in the database"                                                                                                                                                                                                                              |
| D26    | Pauses: may be written closed                                                                              | 1 / 33                       | "keeps the record of when collection was off, in the database"                                                                                                                                                                                                                              |
| D27    | Pauses: changeable after the insert (closed again, reopened, moved)                                        | 1 / 33                       | "keeps the record of when collection was off, in the database"                                                                                                                                                                                                                              |
| D28    | Clock: runs through every pause                                                                            | 1 / 27                       | "stops the clock while collection is off and resumes it without resetting: the steps and the la…"                                                                                                                                                                                           |
| D29    | Clock: a pause still open counts no time                                                                   | 1 / 27                       | "stops the clock while collection is off and resumes it without resetting: the steps and the la…"                                                                                                                                                                                           |
| D30    | Grace: 14 days after a cover a chargeback cut short too                                                    | 1 / 9                        | "of the month in force: reverses the payment once, ends the month today beside its row, voids t…"                                                                                                                                                                                           |
| D31    | Grace: none after any chargeback, wherever the cover now ends                                              | 1 / 13                       | "of the month in force while the next is paid: nothing is held until the next begins, an upgrad…"                                                                                                                                                                                           |
| D32    | Periods: drop no_overlap (expected to stand behind _contiguous)                                            | 0 / 33                       | Survives, as expected: a new period must begin where the cover ends (`_contiguous`), so it cannot overlap one still covering. Then run 1: 0 / 66 across the five specs and run 2: 0 / 67 across the five specs                                                                              |
| D33    | Periods: _contiguous from the dates granted, as before the change                                          | 1 / 1                        | "ends the month in force today by a record beside it, invoices a fresh month at the full price…"                                                                                                                                                                                            |
| D34    | Invoices: one_per_period counts every invoice not void, as before the change                               | 1 / 4                        | "on the first day of a month paid in advance: that month is ended before it begins, and the fre…"                                                                                                                                                                                           |
| D35    | Invoices: drop one_per_period                                                                              | 1 / 25                       | "reads where the cover ends from what each period still covers, not from the dates it was grant…"                                                                                                                                                                                           |
| D36    | Invoices: next_period from the dates granted, as before the change                                         | 1 / 1                        | "ends the month in force today by a record beside it, invoices a fresh month at the full price…"                                                                                                                                                                                            |
| D37    | Entitlements: held in a gap a chargeback left                                                              | 1 / 13                       | "of the month in force while the next is paid: nothing is held until the next begins, an upgrad…"                                                                                                                                                                                           |
| A1     | A payment after its chargeback is not reversed (the invoice-side check stays)                              | run 1: 1 / 14; run 2: 1 / 15 | "delivered before its payment: the payment still pays, is reversed in the same transaction, and…"                                                                                                                                                                                           |
| A1+D10 | A payment after its chargeback is not reversed, and the invoice-side check is dropped                      | run 1: 1 / 14; run 2: 1 / 15 | "delivered before its payment: the payment still pays, is reversed in the same transaction, and…"                                                                                                                                                                                           |
| A2     | A chargeback of a paid invoice reverses nothing (the chargeback-side check stays)                          | run 1: 1 / 9; run 2: 1 / 9   | "of the month in force: reverses the payment once, ends the month today beside its row, voids t…"                                                                                                                                                                                           |
| A3     | A chargeback ends its whole month, not from today                                                          | run 1: 1 / 9; run 2: 1 / 9   | "of the month in force: reverses the payment once, ends the month today beside its row, voids t…"                                                                                                                                                                                           |
| A4     | A chargeback does not settle the subscription: no lapse until the job runs                                 | run 1: 1 / 9; run 2: 1 / 9   | "of the month in force: reverses the payment once, ends the month today beside its row, voids t…"                                                                                                                                                                                           |
| A5     | A lost dispute after a won one is a chargeback                                                             | run 1: 1 / 16; run 2: 1 / 17 | "moves nothing for a dispute opened or won, lost after a win, lost for another amount, or lost…"                                                                                                                                                                                            |
| A6     | A lost dispute on a voided invoice is a chargeback                                                         | run 1: 1 / 16; run 2: 1 / 17 | "moves nothing for a dispute opened or won, lost after a win, lost for another amount, or lost…"                                                                                                                                                                                            |
| A7     | A second lost dispute for a charged-back invoice is applied again                                          | run 1: 1 / 15; run 2: 1 / 16 | "applies a chargeback once, however often it is delivered, and reports after it change nothing"                                                                                                                                                                                             |
| A8     | The billing job records no pause                                                                           | run 1: 1 / 27; run 2: 1 / 28 | "stops the clock while collection is off and resumes it without resetting: the steps and the la…"                                                                                                                                                                                           |
| A9     | While collection is off, the job invoices and duns as usual                                                | 1 / 31                       | "invoices nothing and tells nobody to pay while collection is off; the month’s sequence starts…"                                                                                                                                                                                            |
| A10    | A pending subscription’s never-paid end ignores pauses                                                     | 1 / 29                       | "pauses the first invoice’s fourteen days too: never paid, it ends later by exactly the time co…"                                                                                                                                                                                           |
| A11    | A live subscription lapses 14 calendar days after its cover, whatever the clock or a chargeback says       | 1 / 9                        | "of the month in force: reverses the payment once, ends the month today beside its row, voids t…"                                                                                                                                                                                           |
| A12    | Dunning steps fall due by the calendar, ignoring pauses                                                    | 1 / 27                       | "stops the clock while collection is off and resumes it without resetting: the steps and the la…"                                                                                                                                                                                           |
| A13    | Dunning steps once per invoice, not once per month                                                         | 1 / 3                        | "in the sequence of an unpaid month, reprices that month from where it began, and neither reset…"                                                                                                                                                                                           |
| A14    | The dunning view never reads paused                                                                        | 1 / 27                       | "stops the clock while collection is off and resumes it without resetting: the steps and the la…"                                                                                                                                                                                           |
| A15    | The dunning view’s lapse day ignores pauses                                                                | 1 / 27                       | "stops the clock while collection is off and resumes it without resetting: the steps and the la…"                                                                                                                                                                                           |
| A16    | An upgrade waits for the next month, as before the change                                                  | 1 / 1                        | "ends the month in force today by a record beside it, invoices a fresh month at the full price…"                                                                                                                                                                                            |
| A17    | An upgrade leaves a month paid in advance standing                                                         | 1 / 2                        | "forfeits a month paid in advance: it is ended before it begins, and nothing is refunded"                                                                                                                                                                                                   |
| A18    | An upgrade is allowed in a gap a chargeback left                                                           | 1 / 13                       | "of the month in force while the next is paid: nothing is held until the next begins, an upgrad…"                                                                                                                                                                                           |
| A19    | A version at the same price is an upgrade                                                                  | 1 / 6                        | "a version not dearer per month waits for the next month, as before"                                                                                                                                                                                                                        |
| A20    | An upgrade leaves the unpaid invoice open                                                                  | 1 / 3                        | "in the sequence of an unpaid month, reprices that month from where it began, and neither reset…"                                                                                                                                                                                           |
| A21    | The dunning view lists only the open invoice’s steps, not the month’s                                      | 1 / 3                        | "in the sequence of an unpaid month, reprices that month from where it began, and neither reset…"                                                                                                                                                                                           |
| A22    | A chargeback’s notice ignores an upgrade that had already ended the month                                  | run 2: 1 / 13                | "of a month an upgrade had already ended: only the payment is reversed, the fresh month runs on…"                                                                                                                                                                                           |

### Recorded runs (the three rules)

Every run used this session's own databases, never the default test database:

- `pmtp_p8s2_test` with Redis index 7, for the branch;
- `pmtp_p8s4wt_test` with Redis index 8, for the scratch worktree and both mutation runs;
- `pmtp_p8s4_scratch` with Redis index 9, for the migration check and the timing.

| Run                                                                                          | Result                                                                                                                                                                                                                                                                                                                                             | Cause and fix                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `subscription-endings.spec.ts`, first run                                                    | 27 of 33 passed, 6 failed                                                                                                                                                                                                                                                                                                                          | Three faults in the tests. Notices delivered together tie on their own time, so they are now ordered by their outbox events. Three raw inserts used one parameter as both a uuid and text, which Postgres cannot type, so each now has its own. The race of an upgrade against a chargeback expected `SUBSCRIPTION_STATE_INVALID`, where the lock had made the upgrade find nothing open: `NOT_FOUND`, the existing contract for any change after a lapse |
| `subscription-endings.spec.ts`, second run                                                   | 33 of 33                                                                                                                                                                                                                                                                                                                                           | —                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `subscriptions.e2e-spec.ts`, first run                                                       | 1 of 4 failed, with 401                                                                                                                                                                                                                                                                                                                            | The test moved the clock a week, past the access token's life. It now signs in again after each move                                                                                                                                                                                                                                                                                                                                                      |
| `subscriptions.e2e-spec.ts`, second run                                                      | 4 of 4                                                                                                                                                                                                                                                                                                                                             | —                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `pnpm lint`, first run                                                                       | 2 errors from `pmtp/tenant-scoped-access`: the dunning steps were read and written with raw SQL naming `subscription_invoices`                                                                                                                                                                                                                     | Fixed, not suppressed. The month's invoices are read through `FeeTables.subscriptionInvoices` in the organization's scope, and the steps are matched on their ids                                                                                                                                                                                                                                                                                         |
| The four subscription specs, after that fix                                                  | 62 of 62                                                                                                                                                                                                                                                                                                                                           | —                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Full integration suite, first attempt                                                        | Stopped. Postgres restarted itself about ten times between 12:30 and 12:48 UTC, each time after "server process exited with exit code 2", during the concurrency-heavy phase 6 specs. Five files failed or could not start, and no assertion failed: every error read "the database system is in recovery mode" or "not yet accepting connections" | Not this change's. No subscription code runs in those specs, and main's CI passed them. The machine was short of memory, with 7 GB of its 8 GB swap in use. Every database-heavy run after it ran alone, and the mutation script runs again any run a restart touches                                                                                                                                                                                     |
| Migration, four ways                                                                         | As recorded above                                                                                                                                                                                                                                                                                                                                  | —                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| The independent review                                                                       | As recorded above                                                                                                                                                                                                                                                                                                                                  | One fix, and one new test                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| The new test, alone                                                                          | 1 of 1                                                                                                                                                                                                                                                                                                                                             | —                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Mutation run 1                                                                               | 59 mutations: 54 caught, 5 survived by design                                                                                                                                                                                                                                                                                                      | —                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Mutation run 2, on the final code                                                            | The baseline 67 of 67; the ten mutations of `subscription-payments.ts` caught; the survivors 0 failed of 67                                                                                                                                                                                                                                        | —                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| The entitlement function, timed                                                              | 2,000 calls in 97 ms, against 14 ms for the earlier one                                                                                                                                                                                                                                                                                            | Recorded as a risk above                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `pnpm docs:api`                                                                              | Exit 0: 34 folders, 295 requests                                                                                                                                                                                                                                                                                                                   | The OpenAPI document and the Postman collection are regenerated in the same commit                                                                                                                                                                                                                                                                                                                                                                        |
| The repository scans (INV-E5, the custody scan, the tenant-scope rule), the new files staged | 104 of 104                                                                                                                                                                                                                                                                                                                                         | Staged first, because the INV-E5 scan reads tracked files                                                                                                                                                                                                                                                                                                                                                                                                 |
| gitleaks 8.30.1, over the 24 changed files and the branch's first commit                     | No leaks                                                                                                                                                                                                                                                                                                                                           | —                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Full run on the branch, on the final code: lint, typecheck, build, every suite               | All pass: unit 2,359 of 2,359 in 81 files; integration 1,207 of 1,207 in 66 files, in 23 minutes with no restart; e2e 337 of 337 in 38 files; realtime 6 of 6, against the rebuilt app                                                                                                                                                             | Each suite ran alone                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `pnpm format:check`                                                                          | Fails only on the untracked `docs/testing/` files                                                                                                                                                                                                                                                                                                  | Not this session's work, and not committed. CI checks a clean checkout. Every changed file passes prettier                                                                                                                                                                                                                                                                                                                                                |

## Phase 8 closed against the specification on 2026-12-15

**Coverage.** Phase 8 covers:

- 86 rows of SRS-PMTP-001: ADS-001 to ADS-030, PRT-001 to PRT-031 and ANL-001 to ANL-025;
- INV-E1 to INV-E6.

Every row was judged against its statement in the specification, not against the phase
prompt, which predates the specification. All 86 statements in the matrix are the
specification's: the reconciliation of 2026-12-14 set them against the PDF, and for this
close a script compared each again with the rendering in `docs/specs/`. The six
differences it found are the rendering's own:

- three gates cut short at "[GATE-";
- the spellings "usecase" and "gatepassing";
- ANL-025 running into the next section.

The PDF gives ANL-025's priority, which the rendering lost: P0.

**The outcome, in one line: of the 86 rows, 57 are built and proven, none is withdrawn
whole, 11 are not built, and 18 are built in part.** Each of the 29 that are not proven
names below what it waits for: a gate, missing text, the product owner, the frontend, or
a build. Of the invariants:

- INV-E1 to INV-E4 and INV-E6 are verified;
- INV-E5 is in progress, for the admin interface's screens and marketing copy, which are
  outside this repository.

| Family | Rows | Built and proven | Withdrawn | Not built | Built in part |
| ------ | ---- | ---------------- | --------- | --------- | ------------- |
| ADS    | 30   | 20               | 0         | 3         | 7             |
| PRT    | 31   | 22               | 0         | 4         | 5             |
| ANL    | 25   | 15               | 0         | 4         | 6             |
| Total  | 86   | 57               | 0         | 11        | 18            |

The phase prompt also lists **ADM-012 to ADM-033**: risk, enforcement, support and
configuration. No slice took them up, none is built, and the matrix has no row for any of
them. They are [below](#adm-012-to-adm-033).

### Built and proven (57)

Each of these rows reads `verified`, and its named test has run and its output is
recorded:

- **ADS (20):** ADS-002, ADS-003, ADS-005, ADS-006, ADS-008 to ADS-011, ADS-013 to
  ADS-019, ADS-021 to ADS-024 and ADS-026;
- **PRT (22):** PRT-001 to PRT-019, PRT-022, PRT-023 and PRT-031;
- **ANL (15):** ANL-001 to ANL-010, ANL-012, ANL-013, ANL-016, ANL-019 and ANL-024.

Seven of them are proven in this repository but wait on a gate, or a missing period,
before production uses them:

| ID      | Proven                                                                                                     | Before production                                                                                                                           |
| ------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| ADS-006 | Storefront text is screened against a versioned content standard and moderated                             | `[GATE-LEGAL]`: the standard ships as a marked placeholder, refused in production at boot and at run time, until counsel's wording is added |
| ADS-019 | Nothing third-party is embedded                                                                            | `[GATE-DPIA]`: `FEATURE_THIRD_PARTY_AD_TRACKING` is refused in production at boot, and nothing reads it                                     |
| ADS-021 | Entitlements read on every request, never cached; proven again on the rules of 2026-12-15                  | `[GATE-PSP]`, as for all subscription billing                                                                                               |
| ADS-023 | Recurring, once per month, posted, invoiced; an upgrade's fresh month included                             | `[GATE-PSP]`                                                                                                                                |
| ADS-024 | The documented sequence, entitlement lost only after it completes; its clock stops while collection is off | `[GATE-PSP]`                                                                                                                                |
| PRT-004 | Every partner request authenticated, attributed, limited and logged; the log is never purged               | The audit period is not defined. Purging the log is owed once counsel sets it (`[GATE-LEGAL]`)                                              |
| ANL-024 | No analytics leaves the platform; an import that could send it anywhere fails a test                       | `[GATE-DPIA]` decides whether any ever does                                                                                                 |

PRT-023 and the partner rows are also refused in production at boot until
`[GATE-PARTNER]`; see [what is owed](#owed-before-a-partner-or-an-advertiser-is-real).

### Withdrawn (0)

No row is withdrawn whole. Three clauses are, each by a recorded decision:

- **ADS-020's listing quota and ADS-022's "supply above the new quota"**, by CR-001
  (baseline 1.1). A subscription grants capability, never listings.
- **ANL-011's platform commission and host earnings**, by the product owner on 2026-12-15
  (ADR-0010). They are guest money.
- **ANL-014's payouts** have nothing to report under ADR-0010, which dropped payouts. This
  is a reading, not a recorded withdrawal of the clause.

### Not built (11)

| ID                 | Priority | What it asks                                                                                                 | What it waits for                                                                                                                                                                                 |
| ------------------ | -------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ADS-007            | P1       | Agent profile pages within a storefront, with professional information only                                  | A build. Nothing blocks it, and no slice took it up                                                                                                                                               |
| ADS-027            | P0       | A published advertising policy, enforced through moderation                                                  | **Missing text**: no advertising policy is written. Its prohibited claims, required disclosures and consequences of breach are the product owner's and counsel's. Moderation exists to enforce it |
| ADS-029            | P0       | Discriminatory preference in a listing or advertisement prohibited, and detectable in moderation             | **Missing text**: which preferences are discriminatory in each market, from counsel. Then a screen like the storefront standard's                                                                 |
| PRT-027 to PRT-030 | P2       | Channel mappings, sync attempts, inbound external bookings, and conflict precedence                          | **`[GATE-PARTNER]`**, and PRT-026's written verification. No channel adapter exists, and none is planned                                                                                          |
| ANL-017            | P1       | Platform staff dashboards                                                                                    | A build. Platform staff see revenue alone                                                                                                                                                         |
| ANL-018            | P0       | Operational dashboards separate from commercial ones, with alerts independent of either                      | A build, and the deployment's monitoring. The health endpoints are not dashboards                                                                                                                 |
| ANL-021, ANL-022   | P1       | An organization's reports exported in a documented format, asynchronously, through a short-lived signed link | A build. The figures are served as JSON with their definitions, but there is no export                                                                                                            |

### Built in part (18), and what the rest waits for

**A gate (3)**

| ID      | Built                                                                                  | Waits for                                                                                         |
| ------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| ADS-028 | A moderator's takedown withdraws a listing for any reason (TRU-029)                    | `[GATE-LEGAL]`: the consumer-protection rules on price, availability and material characteristics |
| PRT-020 | Attribution with no cookie and no cross-site identifier, refused in production at boot | `[GATE-DPIA]`: the lawful basis, the assessment, and the cookie and privacy notice                |
| ANL-023 | A person appears in analytics only as a random pseudonym                               | `[GATE-LEGAL]`: the retention schedule, and then its purge                                        |

**The product owner (2)**

| ID      | Built                                                                                      | Waits for                                                                                                                                                                              |
| ------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PRT-021 | Each partner's own referred arrivals, exclusions and credits; `earnedCommission` is `null` | The commission, deferred on 2026-12-15. Its basis, if ever built, is the listing-fee revenue of the organizations a partner referred, never reservations. Paying it needs `[GATE-PSP]` |
| PRT-026 | No connector work is scheduled, and none is built                                          | The written verification of a marketplace's partner programme, owed before any connector work is scheduled                                                                             |

**Missing text (2)**

| ID      | Built                                                                                      | Waits for                                                                                                                                                            |
| ------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ADS-020 | Four named entitlements: promoted placements, analytics depth, feed access and staff seats | ADS-020 names a storefront tier, and CR-001's ORG-027 names advertising credits. Neither is defined: what a tier changes, or what a credit buys. The product owner's |
| ANL-025 | Platform revenue for any past period, reproduced from the append-only ledger               | No statutory or audit report is defined. Its content is finance's and counsel's                                                                                      |

**The frontend's half, outside this repository (5)**

| ID      | Built here                                                                                 | The frontend's half                |
| ------- | ------------------------------------------------------------------------------------------ | ---------------------------------- |
| ADS-004 | The licence's number, class, authority and expiry on the public storefront, where required | Displaying it                      |
| ADS-012 | One `placement: "promoted"` label on every promoted result, which no parameter removes     | Showing it, not dismissible        |
| ADS-025 | Cancellation at the end of the cover with no refund; the terms accepted by version         | Showing the terms before purchase  |
| PRT-024 | The one channel slot reports `unconfigured`, the contract's only status                    | The back office's display          |
| PRT-025 | No marketplace named anywhere the API serves or documents, enforced by a test              | The screens and the marketing copy |

**A build in this repository, with nothing blocking it (6)**

| ID      | Built                                                                                                   | Not built                                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| ADS-001 | The public storefront: name, logo, banner, description, trust signals, licences and published supply    | Branches, coverage areas and a contact route. Branches wait on ORG-007: a branch has no address, staff or hours |
| ADS-030 | Such a listing can be reported and taken down (TRU-029)                                                 | A risk score that repeat breach affects (TRU-032, ADM-012)                                                      |
| ANL-011 | Platform revenue, per currency and kind, from the ledger                                                | The value of stays reserved, from each reservation's `StayPriceSnapshot`, never summed into revenue             |
| ANL-014 | An organization's own listings published, enquiries, viewings, booking requests, acceptances and nights | Listing views, response times, occupancy and its own revenue                                                    |
| ANL-015 | An administrator sees the whole organization                                                            | The agent's own view                                                                                            |
| ANL-020 | No figure shown to an organization includes another party's activity                                    | A suppression rule, owed before the first benchmark or market figure                                            |

### ADS-007, ADS-010, ADS-011 and ADS-025 to ADS-030

The phase prompt names none of these nine. Slices 2 and 3 built four of them anyway,
from the specification. The other five stand as follows:

| ID      | Priority | What it asks                                                                                                                                  | Whether anything built meets it                                                                                                                                                                                            | Status        |
| ------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| ADS-007 | P1       | Agent profile pages within a storefront, carrying only professional information, and no personal address or phone without the agent's consent | No. The storefront shows its members' licences (ADS-004), from phase 2's agent profiles, but has no page per agent                                                                                                         | `not-started` |
| ADS-010 | P1       | Pricing either a fixed-price slot or an auction, the model recorded on every delivered impression                                             | Yes, slice 2. Fixed price from a rate card. Every impression and click records its pricing model and unit price                                                                                                            | `verified`    |
| ADS-011 | P2       | Where an auction is used: its rules documented, its clearing basis stated, and the platform never bidding in it                               | Yes, by having none. An auction is refused by name in the use-case and by the CHECK `ad_campaigns_pricing_valid`, so the clauses have nothing to apply to. Building one would need its rules written first                 | `verified`    |
| ADS-025 | P1       | Cancellation at the end of the paid period, no partial-period refund unless the plan states one, and the terms shown before purchase          | The backend half, slice 3. Showing the terms is the frontend's                                                                                                                                                             | `in-progress` |
| ADS-026 | P2       | Trials and promotional pricing as plan versions with an end date, ending with no manual step                                                  | Yes, slice 3                                                                                                                                                                                                               | `verified`    |
| ADS-027 | P0       | A published advertising policy, defining prohibited claims, required disclosures and the consequences of breach, enforced through moderation  | No policy is written. A campaign carries no text of its own: what it shows the public is the listing it promotes, under the promoted label, and listings are moderated. But no policy says what an advertisement may claim | `not-started` |
| ADS-028 | P0       | Listing content accurate on price, availability and material characteristics; a materially misleading listing withdrawn, `[GATE-LEGAL]`       | In part. A moderator's takedown withdraws any listing (TRU-029). The consumer-protection rules are counsel's                                                                                                               | `in-progress` |
| ADS-029 | P0       | Discriminatory preference in a listing or advertisement prohibited, and detectable in moderation                                              | No. Campaign targeting refuses protected attributes (ADS-018), but nothing screens listing text                                                                                                                            | `not-started` |
| ADS-030 | P1       | A bait listing, one already sold or let, or one at a price not honoured, removable as a breach; repeat breach raising the risk score          | In part. Such a listing can be reported and taken down (TRU-029). No risk score exists (TRU-032)                                                                                                                           | `in-progress` |

### Owed before a partner or an advertiser is real

**Before the first production partner**

| What                                               | Why                                                                                                                                                                                           |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[GATE-PARTNER]`: a signed partner agreement       | Production refuses `FEATURE_PARTNER_FEED` and `FEATURE_CHANNEL_SYNC` at boot until it closes                                                                                                  |
| A database role for partner reads                  | ADR-0008's revisit kept row-level security deferred, and owes this defence in depth before the first production partner credential is issued                                                  |
| The access log's audit period                      | PRT-004 keeps the log "for the audit period", which the specification does not define: its retention periods wait on counsel, `[GATE-LEGAL]`. The log is never purged until the period is set |
| `[GATE-DPIA]` for referral tracking                | Production refuses `FEATURE_REFERRAL_TRACKING` at boot. PRT-020's lawful basis, the assessment, and the cookie and privacy notice come first, then a real `REFERRAL_SIGNING_SECRET`           |
| PRT-026's written verification                     | Before any connector work for a named marketplace is scheduled                                                                                                                                |
| A commission agreement, if partners are to be paid | PRT-021's commission is deferred. Its basis is recorded, and paying it needs `[GATE-PSP]`                                                                                                     |

**Before the first production advertiser**

| What                                      | Why                                                                                                                                                                                                                                                  |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[GATE-PSP]`                              | No campaign starts while fee collection is off (`ADVERTISING_BILLING_OFF`), and advertising needs a subscription that grants the slot, which nobody can buy until then (`SUBSCRIPTION_BILLING_OFF`). Collecting advertising receivables is not built |
| `[GATE-DPIA]` for third-party ad tracking | `FEATURE_THIRD_PARTY_AD_TRACKING` is refused in production at boot, and nothing reads it (ADS-019)                                                                                                                                                   |
| The advertising policy                    | ADS-027: not written                                                                                                                                                                                                                                 |
| The promoted label in the user interface  | ADS-012's frontend half                                                                                                                                                                                                                              |

**Before an organization relies on its storefront or its subscription**

| What                                                          | Why                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[GATE-LEGAL]` for the storefront content standard            | ADS-006's standard is a marked placeholder that production refuses. Counsel's wording goes in as a new version, with no code change                                                                                                                                                                                                                                                             |
| A malware scanner                                             | Storefront images stay quarantined in production without one                                                                                                                                                                                                                                                                                                                                    |
| `[GATE-LEGAL]` for LEG-022                                    | Where the market gives a subscriber a distance-selling or cooling-off right, the platform must implement it. It is not built, and has no matrix row                                                                                                                                                                                                                                             |
| The product owner's three confirmations of 2026-12-15's rules | [Above](#read-this-first-the-three-rules-before-production): the month paid in advance, the unpaid upgrade and the chargeback's gap. **Answered later that day** in [the follow-ups](#follow-ups-to-the-close-later-on-2026-12-15). One new question takes their place: whether an upgrade repeated every month, with a change back each time, is part of the window the product owner accepted |

### ADM-012 to ADM-033

The phase prompt lists "the remaining ADM-012 to ADM-033 (risk, enforcement, support,
configuration)" among the requirements to satisfy, and its "done when" asks for those rows
to read `verified`. None of its five slices builds them. The matrix has no row for any of
the 22, and none is built.

Three things already built touch them, without meeting any:

- **Gated feature flags (ADM-030 and ADM-031).** Production refuses each gated flag at
  boot. But a flag is an environment variable, so it does not record who enabled it, and
  no gate evidence is recorded against it.
- **The risk score (ADM-012).** None exists, as TRU-032 records.
- **Operational parameters (ADM-028).** Several are configurable, but by environment and
  deployment, not without one.

**The phase closes with these 22 not built.** Each needs a row from the PDF and a phase
of its own.

### The matrix

The rows above are the matrix's as of this commit. This pull request adds the three rules
to the rows for ADS-021 to ADS-025, FEE-017 and FEE-019. It changes no row's status.

## Follow-ups to the close, later on 2026-12-15

Branch `feat/fees-upgrade-rule-and-fee-pauses`, from `main` at the close's merge. The
product owner sent four follow-ups after the close, to go in one pull request. Their
answers are recorded in ADR-0010's "Settled after acceptance", in a commit of their own
before any code.

| Item                                           | What changed                                                                               | Evidence                                                                                                                                              |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. The upgrade rule changes                    | An upgrade is in force at once and priced from the next invoice. Migration `1797520000000` | [Below](#an-upgrade-is-in-force-at-once-and-priced-from-the-next-invoice-ads-021-to-ads-023-ads-025)                                                  |
| 2. Listing fees pause too                      | The clock that lapses a listing stops while collection is off. Migration `1797510000000`   | Phase 7's evidence, "Listing fees pause while fee collection is off", with its mutation run                                                           |
| 3. Why a subscription's chargeback gap differs | Nothing. The reason is recorded beside the behaviour                                       | [Beside the behaviour](#why-the-gap-is-not-invoiced), and [below](#why-a-subscriptions-chargeback-gap-is-not-invoiced-ads-023-fee-019-beside-fee-021) |
| 4. One entitlement read per organization       | Ad delivery reads each advertiser's entitlements once per request, not once per campaign   | [Below](#ad-delivery-reads-each-advertisers-entitlements-once-per-request-ads-021)                                                                    |

The close's three questions for the product owner are answered:

- **A month paid in advance** is no longer given up. It runs out on the better plan.
- **An unpaid upgrade lapsing 14 days after it** no longer arises. An upgrade creates no
  invoice.
- **The chargeback gap** is deliberate, and its reason is recorded.

### Read this first: the follow-ups before production

- **The next release note must describe the final upgrade rule, not the close's.**
  - The close changed what an upgrade means, and this changes it again.
  - The close was never released, so no frontend has built against its rule. The release
    note should describe only this one: in force at once, priced from the next invoice.
  - **Later still, the final rule gained the carry rule**
    ([at the end](#the-carry-rule-later-still-on-2026-12-15)). The release note
    describes that one.
  - It must also say that a listing fee response window's `endsOn` and `endsAt` now
    move later while fee collection is off. Those fields shipped in v0.6.0 (phase 7's
    evidence, "Listing fees pause while fee collection is off").
- **An upgrade can be repeated every month, and this goes further than the window the
  product owner accepted.** It is for the product owner to confirm.
  - **Answered later still on 2026-12-15: closed.** An upgrade is now carried by one
    invoice before a downgrade takes effect.
    [The carry rule](#the-carry-rule-later-still-on-2026-12-15) also says what it leaves
    open. The question as first raised follows.
  - The accepted window is that an organization upgrades, uses the better plan for up to
    about three weeks, and cancels before the next invoice.
  - But an organization need not cancel. It can upgrade, then at once change back to the
    cheaper version. That change waits for the next month, as every downgrade does.
  - So the month runs out on the better plan, and the next invoice is at the cheaper
    price.
  - Repeated each month, an organization holds the dearer plan for almost every day while
    paying the cheaper price. It costs two requests a month.
  - The test of the accepted window does exactly this, once. Nothing guards against it,
    because the product owner said to build no guard against the window. Whether the
    repeat is part of what was accepted is not settled.
- **Nothing here reaches production before `[GATE-PSP]`.** Nobody can subscribe or change
  plan while fee collection is off (`SUBSCRIPTION_BILLING_OFF`), and no listing owes a
  fee until one can be scheduled (FEE-017).
- **"Dearer per month" still decides what an upgrade is, by price alone,** as at the
  close.

### An upgrade is in force at once, and priced from the next invoice (ADS-021 to ADS-023, ADS-025)

**The rule.** The product owner's answer:

- an upgrade grants the new version's entitlements at once;
- the new price applies from the next invoice;
- there is no fresh period, no proration and no refund. The month already paid for runs
  out on the better plan;
- a downgrade is unchanged: it takes effect from the next month.

**Why the close's rule was wrong, in the product owner's words:**

> The rule I gave you was borrowed from listing fees, where no refund on withdrawal is
> right because it penalises leaving. Applied to an upgrade it penalises spending more:
> upgrade on day two and you lose twenty-eight days you already bought.

**What an upgrade does, in one transaction under the subscription's row lock:**

- **raises each month that still covers a date from today on**, and runs on a cheaper
  version;
  - each raise is a row of its own in `subscription_period_upgrades`: the month, the
    version, the instant, who, and when it was recorded;
  - no month's row is edited, and none is ended. A month already on a version at least
    as dear is left alone;
- **moves the subscription to the new version** and clears any scheduled change. It
  audits `SubscriptionChanged` with `upgrade: true`, both versions, the instant and the
  months raised;
- **replaces an unpaid invoice**, if there is one, with one at the new version. An unpaid
  invoice is for the next month not covered, so the new price applies from it.

**What follows:**

- **The new version is in force from the instant of the request.** Entitlements are read
  on every request (ADS-021). `pmtp_subscription_cover` reads the version of the month
  covering an instant as the dearest upgrade in force by then, or else the month's own
  version.
- **`coveredUntil` does not move**, and no invoice is issued. The standing is unchanged:
  `paid` stays `paid`, and a trial stays a trial.
- **The next month is invoiced at the new version**, seven days ahead, as every renewal
  is.

| Case                                           | What happens                                                                                                                                                                                                                                                                   |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A month paid in advance                        | Raised too. It runs on the better plan, and nothing is refunded or given up                                                                                                                                                                                                    |
| On the first day of a month paid in advance    | That month is raised. The month that ended the day before is not                                                                                                                                                                                                               |
| From a trial                                   | The trial runs out on the better plan. The first paid month is at the new price                                                                                                                                                                                                |
| In the dunning sequence of an unpaid month     | Nothing covers today, so no month is raised. The unpaid invoice is replaced at the new price, and its clock runs on: no reset, and no step written twice                                                                                                                       |
| Raised twice                                   | Each upgrade raises the month again. The dearest in force wins                                                                                                                                                                                                                 |
| An upgrade, then a change back                 | The change back waits for the next month. The month runs out on the better plan, and the next invoice is at the cheaper price. See "Read this first". **Changed by the carry rule:** the next invoice is at the upgraded price, and the change applies from the month after it |
| A chargeback of a raised month                 | It ends that month today, like any other, and the subscription lapses at once                                                                                                                                                                                                  |
| While pending or cancelling                    | Refused `SUBSCRIPTION_STATE_INVALID`, as before                                                                                                                                                                                                                                |
| In a gap a chargeback left before a paid month | Refused `SUBSCRIPTION_STATE_INVALID`, as before: there is no month in force to raise                                                                                                                                                                                           |
| While fee collection is off                    | Refused `SUBSCRIPTION_BILLING_OFF`, as before                                                                                                                                                                                                                                  |
| A version the same price or cheaper            | Waits for the next month, as before                                                                                                                                                                                                                                            |

**Two readings where the answer is silent.** ADR-0010 records both.

- **A month already paid in advance runs on the better plan too.** The answer says "the
  month already paid for". A month paid in advance is paid for as well, and giving it up
  is the penalty the answer removed.
- **A trial runs out on the better plan.** A trial is a month the organization holds, so
  it is read as that month.

**The accepted window.** An organization can upgrade, use the better plan for up to about
three weeks, and cancel before the next invoice. The product owner accepts this
deliberately, and no guard is built. "Read this first" records how far it goes.

**The database holds it** (migration `1797520000000-SubscriptionUpgradesInPlace`):

- **`subscription_period_upgrades`.** A raise names a month of its own subscription.
  `_once` allows one raise per month per version. Every foreign key is indexed.
- **Its guard, under the subscription's row lock:**
  - a raise is never changed or deleted (`_immutable`);
  - it raises a month of a live subscription that still covers a date from the upgrade's
    day on (`_in_force`);
  - the new version is dearer per month, in the same currency, than the month's own
    version and every version an earlier raise gave it (`_dearer`). So the dearest raise
    in force is also the latest;
  - at commit, the subscription stands at the version it was raised to (`_moved`,
    deferred).
- **`pmtp_subscription_cover`** is replaced to read the raises. Every reader of
  entitlements reads it already: the database function, the job and the use-cases.
- **The close's `subscription_period_endings` stays, unchanged,** with its guards. Nothing
  writes it now, and every reader still honours its rows. Those rows exist only in tests,
  because nobody could subscribe outside them.
- **`down` refuses while any raise exists**, naming the count. Reverting would turn every
  raised month back to its own version.

**The contract.** No type changes. These meanings change, and the next release must say so:

- **`PATCH …/subscription` naming a dearer version** answers with the new version as
  `plan` and `nextPlan` `null`. The standing is unchanged, and so is `coveredUntil`.
  `openInvoiceId` is the replacement invoice if one was unpaid, and is otherwise `null`.
  The close's answer, a fresh invoice and `dunning`, is gone.
- **`coveredUntil` moves back only for a chargeback,** no longer for an upgrade.
- **`upgradedOn`** in a `subscription_charged_back` notice comes only from a month the
  close's rule ended, which exists only in tests.

### Why a subscription's chargeback gap is not invoiced (ADS-023, FEE-019, beside FEE-021)

**The behaviour, unchanged.** A chargeback of the month in force, while the next month is
already paid for, leaves a gap until that month begins.

- Nothing is held during the gap.
- The gap is not invoiced. A returning customer starts a new month when it pays.

A listing fee is different. FEE-021 invoices a listing for the dates a chargeback
uncovered.

**The reason, recorded by the product owner later on 2026-12-15:**

- **A listing fee's gap matters.** An uncovered listing goes dark, and the platform is
  owed for something that was published.
- **A subscription is capability over time.** When a chargeback ends it, the capability
  stops, and a returning customer starts a new period from then.
- **There is nothing to invoice for weeks nobody had access during.**

**Do not "fix" this.** Read without the reason, it looks like the inconsistency the
product owner asked to be fixed at the close, when subscriptions were made to follow
FEE-019. It is not the same thing. Subscriptions follow FEE-019, because a chargeback
ends what it paid for. They do not follow FEE-021, and must not be made to. The reason
also stands beside the behaviour, under
["Why the gap is not invoiced"](#why-the-gap-is-not-invoiced) in the close's chargeback section.

### Ad delivery reads each advertiser's entitlements once per request (ADS-021)

**What changed.** `AdDelivery.candidates` read entitlements inside its campaign query, so
`pmtp_organization_entitlements` ran once for every deliverable campaign at the placement.
It now reads in three statements:

1. the distinct organizations that have a deliverable campaign at the placement;
2. which of them hold the placement, in one statement
   (`OrganizationEntitlements.holdingPlacement`). That is one entitlement call per
   organization;
3. the deliverable campaigns of those organizations, ordered and limited as before
   (`CANDIDATE_POOL`, 200).

The filters, the order, the limit, the prices and the budget check are unchanged.

**ADS-021 still holds.** ADS-021 forbids caching across requests. It says nothing about
reading once within one.

- Every read asks the database again, and nothing is kept between requests.
- The test "reads each advertiser's entitlements once per request, however many campaigns
  it runs, and keeps nothing for the next request" proves both halves.
  - Two organizations run two campaigns each. A read returns four candidates, with one
    call naming both organizations.
  - One organization's downgrade takes effect at the next read. That read returns that
    organization's campaigns no longer, and its call answers only the other
    organization.

**Measured before and after.**

- **Where:** PostgreSQL 16.4 in Docker, on this 8 GB Mac.
- **What was timed:** `AdDelivery.candidates()` end to end, including the price lookup.
  The "before" form is the earlier query, reproduced verbatim beside the new code.
- **The data:** every organization entitled, and every campaign deliverable at the
  placement.
- **How:** both forms ran in one process, interleaved, on the same data. Each ran 10
  times to warm up, then 100 times, and both returned the same candidates.
- The benchmark is a temporary spec, not committed: the latency suite seeds no campaigns.

| Campaigns | Organizations | Before: median (p95) | After: median (p95)  | Entitlement calls, before → after |
| --------- | ------------- | -------------------- | -------------------- | --------------------------------- |
| 1,000     | 10            | 15.35 ms (23.71)     | **8.62 ms** (14.95)  | 1,000 → 10                        |
| 1,000     | 100           | 25.47 ms (49.14)     | **11.55 ms** (23.69) | 1,000 → 100                       |
| 200       | 10            | 7.79 ms (21.39)      | 7.20 ms (24.01)      | 200 → 10                          |
| 10        | 1             | 2.23 ms (5.21)       | 2.82 ms (5.81)       | 10 → 1                            |

The entitlement calls were counted from `EXPLAIN ANALYZE`: the loops of the subquery.

- **At a thousand campaigns the read takes about half the time.**
- **The close's estimate was 50 ms at a thousand campaigns,** from 0.05 ms a call. That
  figure came from separate calls. Within one statement, a call cost about 7 to 15 µs
  here, so the per-campaign read added about 7 to 14 ms, not 50.
- **At ten campaigns the extra statements cost about 0.6 ms.** At 200 the two forms are
  within the noise.
- **Separate runs, one form at a time, were noisier:**
  - before: 15.25, 42.46, 7.30 and 2.77 ms;
  - after: 7.90, 11.83, 7.92 and 2.72 ms.
  - The interleaved run is the one to compare.
- CI still measures none of this. A latency test with campaigns is owed before
  advertising runs at scale.

### Tests rewritten for the upgrade rule

These tests asserted the close's rule, and now assert the final one. None was loosened:
each asserts the new outcome, and the months, invoices and ledger behind it.
`subscription-endings.spec.ts` holds 38 tests, against the close's 34.

| Test                                                 | Asserted                                                                                            | Now asserts                                                                                                                                                                           |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The upgrade itself                                   | the month in force ended today by a row beside it, and a fresh month invoiced at the full price     | the new version in force from the upgrade's instant and not a millisecond before; no invoice, month or ending written; the ledger unchanged; the next month invoiced at the new price |
| A month paid in advance                              | forfeited: ended before it began, and nothing refunded                                              | raised: it runs out on the new version, nothing is forfeited, refunded or invoiced again, and the month after it is the first at the new price                                        |
| In dunning                                           | the unpaid month repriced from where it began, its clock not reset, and no step repeated            | the same, with the new version granted at once and no month raised or ended                                                                                                           |
| On the first day of a month paid in advance          | that month ended before it began, and the fresh month taking its dates                              | that month runs on the new version from the upgrade, and nothing is invoiced for it again                                                                                             |
| From a trial                                         | the trial ended that day, and a fresh month at the full price                                       | the trial runs out on the new version, and the first invoice, at its end, is at the new price                                                                                         |
| Racing the payment, in rounds                        | one fresh month at the new price, and money that paid for nothing sent to finance                   | paid first: the paid month is raised too, and nothing is issued. Upgraded first: the renewal is reissued at the new price, and the payment for the void one goes to finance           |
| At once                                              | two upgrades end each month once and start one fresh month                                          | three upgrades raise the month once, issue nothing, and record one change                                                                                                             |
| New                                                  |                                                                                                     | raised twice, each version in force from its own instant; and the accepted window                                                                                                     |
| A chargeback racing an upgrade, in rounds            | either the subscription lapses and the upgrade is refused, or the fresh month stands in its dunning | lapsed either way, with nothing held: an upgrade made first keeps nothing alive. The payment is reversed once either way                                                              |
| A chargeback of a month an upgrade ended             | that month ended by the use-case                                                                    | the same case, with its ending written by a test helper as the close's rule wrote it, because no upgrade writes one now                                                               |
| New                                                  |                                                                                                     | a chargeback of a raised month ends it today like any other, with no dunning                                                                                                          |
| A chargeback in the gap before a paid month          | after the gap, an upgrade starting a fresh month                                                    | after the gap, an upgrade raising the paid month, with `coveredUntil` unmoved and nothing issued                                                                                      |
| The endings' guards, written past the use-cases      | endings made by upgrades                                                                            | endings written by the helper, and the close's migration refusing to revert while one exists                                                                                          |
| New                                                  |                                                                                                     | the raises' guards, written past the use-cases: `_in_force`, `_dearer` (the same price, cheaper, the version already raised to, and one below it), `_moved` and `_immutable`          |
| `subscriptions.spec.ts`, "Back up"                   | the fresh month invoiced and the ending recorded                                                    | the upgrade in force at once, `coveredUntil` unmoved, no invoice issued, the raise recorded, no ending, and the next month invoiced at the new price                                  |
| `subscription-seats.spec.ts`, the upgrade on 10 June | the seats kept once the fresh month is paid                                                         | the seats granted at once, and kept once the renewal at the new price is paid                                                                                                         |
| `subscriptions.e2e-spec.ts`                          | `dunning` and a fresh invoice after an upgrade                                                      | `paid`, `coveredUntil` unmoved and no invoice; the replay equal, with one raise and no invoice; the renewal at the new price, its dunning paused and resumed, and paid                |

`subscriptions.spec.ts` lists the database functions whose source names a subscription
or an entitlement. The list gains the two new guard functions. Its check that no trigger
on a supply table calls one is unchanged.

**The concurrent rounds still went both ways:**

| Race                                                  | Rounds | One way                 | The other            |
| ----------------------------------------------------- | ------ | ----------------------- | -------------------- |
| An upgrade and the payment of the renewal it reprices | 6      | the payment first: 3    | the upgrade first: 3 |
| An upgrade and a chargeback of the month in force     | 6      | the chargeback first: 3 | the upgrade first: 3 |
| A payment and its chargeback, free-running            | 10     | 5                       | 5                    |

### Mutation run over the upgrade

It ran with the listing fee pause's, in the same way. Phase 7's evidence says how, in
"Listing fees pause while fee collection is off", under "Mutation run".

- Each mutation ran `subscription-endings.spec.ts` with `--bail=1`.
- Each restore was checked byte for byte.

**Run 1, at `de59632`: 13 of 14 killed.**

| ID  | Mutation                                                                             | Killed by                                      |
| --- | ------------------------------------------------------------------------------------ | ---------------------------------------------- |
| U1  | Cover: ignores upgrades (the period's own version)                                   | The upgrade itself                             |
| U2  | Cover: the cheapest upgrade in force wins                                            | Raised twice                                   |
| U3  | Cover: an upgrade is in force before its instant                                     | The upgrade itself                             |
| U4  | Guard: drop _immutable (an upgrade changed or deleted)                               | The raises' guards, written past the use-cases |
| U5  | Guard: a period over by the upgrade's day is raised                                  | The raises' guards, written past the use-cases |
| U6  | Guard: another subscription's period, or a lapsed subscription's, is raised          | The raises' guards, written past the use-cases |
| U7  | Guard: an upgrade to the same price (>= to >)                                        | The raises' guards, written past the use-cases |
| U8  | Guard: an upgrade to another currency                                                | **Survived**, all 38 tests passing             |
| U9  | Guard: an earlier upgrade of the period is not compared (raise to a version between) | The raises' guards, written past the use-cases |
| U10 | Guard: drop _moved (the subscription left at another version)                        | The raises' guards, written past the use-cases |
| U11 | Use case: an upgrade waits for the next month, as a downgrade does                   | The upgrade itself                             |
| U12 | Use case: the unpaid invoice is not repriced                                         | In dunning                                     |
| U13 | Use case: a prepaid month is not raised (only the month in force)                    | A month paid in advance                        |
| U14 | Use case: the chargeback gap no longer refuses an upgrade                            | A chargeback in the gap before a paid month    |

**U8 survived run 1. It drops the guard's currency clause.**

- The use-cases price every plan in the billing currency, and compare only versions in
  one currency, so no application path reaches the clause.
- The database, though, accepts a plan version in another currency written by hand. A
  raise to it would then pass as "dearer" on its amount alone, which compares nothing.
- "The raises' guards" now writes such a version, at ten times the price, and expects
  `_dearer`.

**Run 2, at `4b73e6b`: U8 killed.** The baseline passed first, 53 of 53.

| ID  | Mutation                              | Killed by                                      |
| --- | ------------------------------------- | ---------------------------------------------- |
| U8  | Guard: an upgrade to another currency | The raises' guards, written past the use-cases |

### Migrations `1797510000000` and `1797520000000`

Both are hand-written, forward-only, and were reviewed line by line.

- `1797510000000-ListingFeeCollectionPauses` holds no records. Phase 7's evidence
  describes it.
- `1797520000000-SubscriptionUpgradesInPlace` is described under "The database holds
  it" above.

**Applied to a fresh database and to populated ones, on 2026-12-15.** One scratch
database, through the migration CLI and the e2e global setup:

| Step                                                                                                                                                                                    | Result                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0. Fresh, on an empty database, through the migration CLI                                                                                                                               | All 40 migrations applied, exit 0                                                                                                                                                                                                                        |
| 1. Fresh again, then populated over HTTP by the e2e test "keeps the listing up while fee collection is off": a listing whose cover ended while collection was off, overdue, then lapsed | 1 listing, 1 fee, 1 invoice, 1 period, 1 collection pause, 1 ledger posting and 102 audit events. The three new functions and the two guard functions are present, the dunning clock is now SQL, and the reminder function returns its two new columns   |
| 2. Both reverted over that data, the later first                                                                                                                                        | Exit 0 both times. Every count unchanged. The new functions and the upgrades table are gone. The dunning clock is back in PL/pgSQL, and the reminder function returns its six earlier columns. The withdrawn listing reads `unpaid`, as both rules agree |
| 3. Both applied again over the same data                                                                                                                                                | Exit 0, two migrations applied. Every count, function and answer as in step 1                                                                                                                                                                            |
| 4. Fresh, populated by "subscribes once per key": a paid, live subscription. `1797520000000` reverted, then applied again over it                                                       | 1 subscription, 1 invoice, 1 period and 1 ledger posting. Exit 0 both ways. The entitlements read the same throughout: `paid`, covered until 2027-06-03, with feed access and advanced analytics                                                         |
| 5. Fresh, populated by "upgrades at once under a key", which leaves a raise and a pause, then reverted                                                                                  | Refused: "Cannot revert SubscriptionUpgradesInPlace1797520000000 while it holds records the earlier schema cannot: 1 period upgrade(s)." Nothing dropped: 40 migrations still applied, every count and function unchanged, and the raise kept            |

CI's "Migrations are reversible" step reverts `1797520000000` and applies it again on an
empty database.

### The matrix

This pull request changes the rows for INV-D8, FEE-010 to FEE-012, FEE-017, FEE-020 and
ADS-021 to ADS-025. It changes no row's status, and adds or removes none.

- INV-D8's statement gains the overdue clause, as the product owner set it, and its
  evidence the pause. It stays `verified`, with the mutation run in phase 7's evidence.
- Prettier re-padded the two tables those rows sit in. So the diff shows other rows too,
  but their text is unchanged.

### Recorded runs (the follow-ups)

Every run used this session's own databases, never the default test database:

- `pmtp_p8s2_test` with Redis index 7, for the branch;
- `pmtp_p8s4wt_test` with Redis index 8, for the mutation worktree and both mutation runs;
- `pmtp_p8s4_scratch` with Redis index 9, for the migration check and the timing.

| Run                                                                              | Result                                                                                                                                                                                 | Cause and fix                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The listing-fee publication, notices and standing specs, after the pause         | 31 of 32 passed, 1 failed                                                                                                                                                              | `listing-fee-standing.spec.ts` compares the whole billing view, which gained `overdue`. It now asserts `overdue: null`, and the response window's `paused: false`. The spec passed 7 of 7 on the next run                                     |
| `subscriptions.spec.ts` and `subscription-seats.spec.ts`, after the upgrade rule | 26 of 27 passed, 1 failed                                                                                                                                                              | The supply test lists every database function whose source names a subscription, and the two new guard functions were not on it. They are added. Its check that no trigger on a supply table calls one is unchanged. 24 of 24 on the next run |
| The timing, first two attempts                                                   | Failed in the benchmark's own setup: an access token expired, then a second-factor challenge                                                                                           | Faults in the setup of the temporary benchmark, which is not committed. The runs that timed both forms passed 4 of 4                                                                                                                          |
| The subscription and advertising specs, after the hoist                          | 58 of 59 passed, 1 failed                                                                                                                                                              | The new test created a moderator, and the spec's world already had one, so creating it again failed at its email verification. It reuses the world's moderator, and passed on the next run                                                    |
| `listing-fee-pauses.spec.ts`, after the mutation run's fix                       | 13 of 13, then each of the two newest alone                                                                                                                                            | —                                                                                                                                                                                                                                             |
| Mutation run 1, at `de59632`                                                     | Baseline 49 of 49. 40 mutations: 33 killed, 7 survived                                                                                                                                 | Each survivor now has a test. One exposed the reminder regression, fixed in `efad47a`                                                                                                                                                         |
| `subscription-endings.spec.ts`, with the currency case                           | 38 of 38                                                                                                                                                                               | —                                                                                                                                                                                                                                             |
| Mutation run 2, at `4b73e6b`                                                     | Baseline 53 of 53. 9 mutations: all killed                                                                                                                                             | —                                                                                                                                                                                                                                             |
| The migration check                                                              | Six steps, as recorded above: fresh, populated, both reverted and applied again over data, and the refusal while a raise exists                                                        | —                                                                                                                                                                                                                                             |
| `pnpm docs:api`                                                                  | Exit 0: 34 folders, 295 requests                                                                                                                                                       | The OpenAPI document and the Postman collection are regenerated in the same commit                                                                                                                                                            |
| gitleaks 8.30.1, over the branch's commits and the changed files                 | No leaks                                                                                                                                                                               | —                                                                                                                                                                                                                                             |
| Full run on the branch, on the final code: lint, typecheck, build, every suite   | All pass: unit 2,359 of 2,359 in 81 files; integration 1,227 of 1,227 in 67 files, in 27 minutes with no restart; e2e 338 of 338 in 38 files; realtime 6 of 6, against the rebuilt app | Each suite ran alone                                                                                                                                                                                                                          |
| `pnpm format:check`                                                              | Fails only on the untracked `docs/testing/` files                                                                                                                                      | Not this session's work, and not committed. CI checks a clean checkout. Every changed file passes prettier                                                                                                                                    |

## The carry rule, later still on 2026-12-15

Branch `feat/fees-upgrade-carried-by-an-invoice`, from `main` at `66c41ab`, where the
follow-ups merged. The product owner answered the follow-ups' two questions and added a
third item, all for one pull request. The answers are in ADR-0010's "Settled after
acceptance", recorded in a commit of their own (`88502f2`) before any code.

| Item                                    | What changed                                                                                                                                     | Evidence                                                                                                       |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| 1. Close the repeated upgrade           | An upgrade is carried by one invoice at its price before a downgrade takes effect. Migration `1797530000000`, and `nextPlanFrom` in the contract | [Below](#an-upgrade-is-carried-by-one-invoice-before-a-downgrade-takes-effect-ads-021-ads-022-ads-023-ads-025) |
| 2. Overdue days are not billed          | No code. The reason stands beside the behaviour                                                                                                  | Phase 7's evidence, "Why an overdue listing's days are not invoiced"                                           |
| 3. INV-D8 at the limit of one statement | No code. A note                                                                                                                                  | Phase 7's evidence, at its end                                                                                 |

The follow-ups' question is answered: the repeated upgrade is closed, in the form the
question described it. Their "Read this first" now says so.

### Read this first: the carry rule before production

- **The next release note must describe the final upgrade rule, and only that one.**
  Neither earlier rule was released.
  - An upgrade is in force at once, and priced from the next invoice.
  - A downgrade asked for before an invoice at the upgraded price has been paid takes
    effect from the month after the next invoice, not from the next one. So an upgrade
    always costs at least one month at the dearer rate.
  - `SubscriptionView.nextPlanFrom` is new, and says from when `nextPlan` applies.
  - The note must also carry the follow-ups' change of meaning: a listing fee response
    window's `endsOn` and `endsAt` move later while fee collection is off. Those fields
    shipped in v0.6.0.
- **The loop the product owner described is closed. A slower one remains, and so does a
  different one.** Both are for the product owner, under "What the rule leaves open"
  below.
  - Upgrading every other month still holds the dearer plan nearly always, paying the
    two prices in turn: half the difference, without bound.
  - Cancelling after an upgrade and subscribing again repeats the accepted window every
    month, at the full difference.
  - **Answered on 2026-12-16:** the first is accepted, and the second is closed. See
    "The immediate upgrade, once per organization", the last section of this file.
- **Nothing here reaches production before `[GATE-PSP]`.** Nobody can subscribe or change
  plan while fee collection is off (`SUBSCRIPTION_BILLING_OFF`).

### An upgrade is carried by one invoice before a downgrade takes effect (ADS-021, ADS-022, ADS-023, ADS-025)

**The rule, as the product owner gave it:**

> An upgrade must be carried by at least one invoice before a downgrade takes effect. A
> downgrade requested in the same period applies from the invoice after the one that
> first charges the upgraded price, not the next one. An upgrade therefore always costs
> at least one month at the dearer rate.

**The window and the loop look alike in a changelog, and are not the same.**

- **The window, accepted and unchanged:** one partial month of the difference, once. An
  organization upgrades, uses the better plan until the next invoice, and cancels. No
  guard is built against it.
- **The loop, never accepted:** upgrading and changing back, repeated monthly. Under the
  follow-ups' rule each repeat bought another partial month of the difference, with no
  bound, and every invoice was at the cheaper price.
- So this is not a change of mind about the window. Cancelling is unchanged.

**When an upgrade is carried.** An upgrade is not yet carried while the subscription
stands at a version dearer per month, in the same currency, than the one its latest
month or trial was granted at. An upgrade raises months already granted, and a paid
invoice grants the next month at its own version. So that is exactly the time from an
upgrade to the payment of the first invoice at its price.

**What a change of plan does now** (`changeAppliesFrom` in `subscription-rules.ts`, called
by the subscription use-cases):

- **To a cheaper version, while an upgrade is not carried:** it waits until the month
  after the next one invoiced. `organization_subscriptions.scheduled_from` holds that
  month, and `nextPlanFrom` reports it.
- **Any other change,** a cheaper version once the upgrade is carried included, applies
  from the next month, as before. `scheduled_from` stays null, which means "the next
  month".
- **The next invoice, at the upgraded price, carries the upgrade.** An unpaid one is left
  as it is, because the change does not move the version its month is invoiced at.
- **Paying it keeps the change waiting,** since its month comes before the one the change
  applies to. The invoice after it is at the cheaper version, and paying that puts the
  change in force.
- **An upgrade while a change back waits clears it,** as an upgrade clears any scheduled
  change. Nothing waits, and the next invoice is at the new upgrade's price.
- **Cancelling is unchanged.** A subscription cancelled with a change waiting ends with
  its cover.

| Case                                                          | What happens                                                                                                                         |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Changed back before any invoice at the upgraded price         | The next invoice is at the upgraded price. The change applies from the month after it                                                |
| Changed back while that invoice is open                       | It is left as it is. Clearing the change leaves it too                                                                               |
| In the dunning sequence of the month that carries the upgrade | That month stays at the upgraded price, and so do the entitlements it grants while unpaid. Upgraded there and changed back, the same |
| Cancelled and resumed after changing back                     | The month is invoiced again at the upgraded price                                                                                    |
| Upgraded twice, then changed back to the version between      | Still cheaper than the standing version, so it waits. The next invoice is at the dearest, the latest upgrade's                       |
| A version as dear as the upgrade                              | Not a downgrade: it applies from the next month, and that invoice carries the upgrade                                                |
| From a trial                                                  | The first invoice, at the trial's end, is at the upgraded price. The change applies from the month after it                          |
| Upgraded to a promotion that ends before the next month       | That month is invoiced at the plan's standard version, whatever it costs (ADS-026), and that invoice carries the upgrade             |
| Kept                                                          | Invoiced exactly as before                                                                                                           |
| Changed back after paying an invoice at the upgraded price    | Applies from the next month, exactly as before                                                                                       |

**Someone genuinely upgrading notices no difference.**

- An organization that keeps the plan is invoiced month by month at the upgraded price,
  as before.
- One that changes back after paying an invoice at that price sees the change apply from
  the next month, as before.
- The test "A genuine upgrade" asserts both, invoice by invoice, and that
  `scheduled_from` stays null.

**The database holds it** (migration `1797530000000-SubscriptionUpgradesCarried`):

- **`organization_subscriptions.scheduled_from`**, a date, null on every row the
  migration finds. `_scheduled_from_names_a_change` refuses a month to wait for with no
  change named.
- **`subscription_invoices_upgrade_carried`**, before an invoice is inserted. It runs
  under the subscription's row lock, which `subscription_invoices_guarded` takes first.
  While an upgrade is not carried, it refuses an invoice at a version cheaper than the
  standing one, in the same currency.
  - **One exception, ADS-026's:** a promotion that has ended by the month's first day is
    invoiced at its plan's standard version, whatever that costs. That is not a
    downgrade, so it is let through.
  - Amounts in two currencies are not compared.
- **`pmtp_organization_entitlements`** keeps its signature. In the dunning sequence of an
  unpaid month, nothing covers the present, and the entitlements are that month's: a
  scheduled change only from the month it applies to, and otherwise the subscription's
  own version. Before, the scheduled change was read at once, so a change back waiting
  for July would have shown in June's dunning.
- **`down` refuses while any downgrade waits,** naming the count. Reverting would apply
  it a month early, to an invoice the organization has not been charged the upgrade by.

**The contract:**

- **Added:** `SubscriptionView.nextPlanFrom`, the first day of the month `nextPlan`
  applies from, and null with no change. It is usually the next month invoiced,
  `coveredUntil`.
- **Changed in meaning:** `PATCH …/subscription` naming a cheaper version, after an
  upgrade not yet carried, answers with `nextPlanFrom` a month after `coveredUntil`, and
  leaves `openInvoiceId` as it was. The commit is marked breaking for that reason.
- No route was added or removed. The OpenAPI document and the Postman collection are
  regenerated.

**A behaviour change beside it.** A change of plan now replaces an unpaid invoice only
when the change moves the version that month is invoiced at.

- Before, it voided and reissued the invoice on every change, even when the reissue came
  out at the same version.
- The two differed for a promotion that had ended, whose month is invoiced at the
  standard version either way, and now differ for the invoice that carries an upgrade.
- `subscriptions.spec.ts`'s "replaces an unpaid invoice for the month a change applies
  to" still asserts a replacement whenever the version moves.

### Proof of the carry rule

`subscription-endings.spec.ts` gains a block of 16 tests, "an upgrade is carried by one
invoice at its price before a downgrade takes effect". The spec holds 54 tests, against
the follow-ups' 38.

| Test                                        | What it proves                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Changed back before the upgrade was carried | Upgraded on 4 May and changed back the next day: `nextPlanFrom` is 3 July, and the audit records the month. June is invoiced and paid at the upgraded price, and the change still waits. July is at the cheaper price, and paying it puts the change in force: the dearer plan until 3 July, the cheaper from its first instant                  |
| A genuine upgrade                           | Kept, May to July are invoiced as before. Changed back after paying July at the upgraded price, the change applies from August, the next month, with `scheduled_from` null. August is at the cheaper price, and its dunning holds the cheaper version                                                                                            |
| Changed back with the carrying invoice open | June, already issued at the upgraded price, is left: the same invoice, and nothing voided. Cleared and changed back again, the same. Paid, the change waits for July                                                                                                                                                                             |
| In the dunning of the carrying month        | Two organizations: one changed back in June's dunning, the other upgraded there and changed back. June stays at the upgraded price, and so do the entitlements it grants while unpaid. Once June is paid, July's dunning holds the cheaper version, the change being in force from July                                                          |
| Cancelled and resumed                       | The carrying invoice, voided by the cancellation, is issued again at the upgraded price on resuming, and the change still waits for July                                                                                                                                                                                                         |
| Upgraded twice, back to the version between | The middle version is still cheaper than the standing one, so the change waits: June is at the dearest, and July at the middle                                                                                                                                                                                                                   |
| An upgrade over a waiting change            | It clears the change: `nextPlan` and `scheduled_from` are null, and June is at the new upgrade's price                                                                                                                                                                                                                                           |
| A version as dear is no downgrade           | A twin at the upgraded price applies from June, and June carries the upgrade                                                                                                                                                                                                                                                                     |
| From a trial, changed back                  | The first invoice, at the trial's end on 17 May, is at the upgraded price. The change applies from 17 June                                                                                                                                                                                                                                       |
| A promotion ending before the next month    | Upgraded to a promotion ending on 31 May, and changed back: June is invoiced at the plan's standard version, which the guard lets through, and it carries the upgrade. Another organization on the promotion, with a change to standard waiting, pays June at standard, and its change is cleared                                                |
| Repeated                                    | Upgraded and changed back in May, and again in July: invoices of 5,000, 25,000, 5,000, 25,000 and 5,000 from May to September. The loop the question described, every month at the cheaper price, is closed. What stays open is pinned: July runs on the dearer plan                                                                             |
| Racing the carrying invoice's payment       | Six rounds of a change back and June's payment at once. Either way June is paid at the upgraded price, and the change applies from July                                                                                                                                                                                                          |
| Racing the billing job, forced both ways    | The change first, holding the subscription's row: the job invoices June after it, at the upgraded price. The job first, stopped after writing the invoice: the change leaves that invoice and waits for the month after it                                                                                                                       |
| The database on its own                     | A cheaper June invoice written past the use-cases is refused (`subscription_invoices_upgrade_carried`). One at the upgraded price, and one in another currency, are accepted. A month to wait for with no change named is refused. Once June is paid at the upgraded price, a cheaper July is accepted                                           |
| The promotion exception, on its own         | Written past the use-cases. A promotion's month is let through at its plan's standard version once the promotion has ended. Refused: another plan's standard version, another promotion of the plan, and the standard version while the promotion still runs. A month granted in one currency is not compared with a version standing in another |
| The revert refusal                          | The migration reverts with nothing waiting, and refuses by name with one downgrade waiting                                                                                                                                                                                                                                                       |

**Elsewhere:**

- **`subscription-rules.spec.ts`** gains three unit tests of `changeAppliesFrom`:
  - the month a change waits for, including from 31 January to 28 February, and amounts
    beyond 2^53;
  - any other change from the next month;
  - nothing judged across currencies.
- **`subscriptions.e2e-spec.ts`**, over HTTP: `nextPlanFrom` is null at subscribing and
  at the upgrade. A change back in the upgrade's month reads 3 July, clearing it reads
  null, and a later downgrade, once June is paid at the upgraded price, reads the next month.
- **The accepted window's test,** from the follow-ups, asserted the rule it replaces: the
  change back applied from June. It now asserts the window's outcome, unchanged, and the
  change back waiting for July:
  - `nextPlanFrom` is 3 July;
  - June is issued at the upgraded price, and voided by the cancellation;
  - nothing is charged beyond May.

  No assertion of the window was loosened.

- **`subscriptions.spec.ts`** lists every database function whose source names a
  subscription. It gains `pmtp_subscription_invoices_upgrade_carried`. Its check that no
  trigger on a supply table calls one is unchanged.
- **`tenant-scoping-tables.spec.ts`** writes a subscription entity, which now has
  `scheduledFrom`.

**The races went both ways:**

| Race                                                           | Rounds               | One way              | The other           |
| -------------------------------------------------------------- | -------------------- | -------------------- | ------------------- |
| A change back and the payment of the carrying invoice          | 6, free-running      | the payment first: 3 | the change first: 3 |
| A change back and the billing job invoicing the carrying month | 2, one in each order | the change first     | the job first       |

**A lock cycle, noted and not changed.**

- A change of plan locks its organization's row, then the subscription's. The billing job
  and a payment lock the subscription's row first. Writing an invoice takes a share of
  the organization's row, through its foreign key.
- So a change of plan racing the billing job on one subscription can deadlock.
  PostgreSQL ends one side with 40P01, and the use-cases retry it (`isRetryableConflict`).
  The retry runs alone and succeeds.
- This predates the carry rule: any change racing the job had it.
- The forced test's first version hit it once, in the job-first order. It now holds the
  job at the outbox, after its invoice, and the database's count of deadlocks did not
  move across the run.

### What the rule leaves open: three questions for the product owner

The rule is built as given, and the loop it was given for is closed. Three things remain
that the product owner may not mean to accept. None is guarded, and none should be
without a decision.

**All three were answered on 2026-12-16** (ADR-0010). Each answer is under its question,
and the work it created is in the last section of this file.

**1. An upgrade every other month.** The carry rule makes each upgrade cost one month at
the dearer price. It does not limit how often an organization upgrades.

- Take two versions, A and B, with B the dearer.
- The month a change back takes effect is invoiced at A. Upgrading on its first day
  raises it to B for free, as the upgrade rule says. Changing back again waits for the
  month after next.
- So the months run: B at A's price, then B at B's price, and again.
- The organization holds B nearly all the time and pays the average of A and B: half the
  difference, every month, without bound.
- This is not "one partial month of the difference, once". "Repeated" exhibits it, and
  pins it: July runs on B, invoiced at A.
- **Options:**
  - accept it, because each upgrade does cost a month at the dearer price, which is the
    rule as given;
  - make an upgrade within some months of changing back from that version wait for the
    next month, as a downgrade does;
  - price such an upgrade from the month in force.
- **Answer: accepted, as known and bounded.** It is bounded at half the difference, and
  costs the organization a deliberate action every month. Every way of closing it adds
  state to the plan-change machinery, and the asymmetry it uses is inherent: upgrades
  are at once because punishing an upgrade is bad, and downgrades wait because an
  immediate downgrade is a refund by another name. Revisit it when a real customer is
  seen doing it. "Repeated" keeps pinning it.

**2. Cancelling and subscribing again.** The accepted window is "once", and nothing stops
it being repeated through a new subscription.

- Upgrade early in the month, and cancel before the next invoice, as the window allows.
  The subscription ends with its cover.
- Subscribe again, to the cheaper version. There is no second trial, so the first month
  is paid at once. Upgrade again, and cancel again.
- Each month runs on the dearer plan at the cheaper price, with a gap of minutes at each
  renewal: the full difference, without bound.
- This builds on the window the product owner said to build no guard against, so nothing
  guards it.
- **Options:**
  - accept it;
  - allow the window once per organization, so a later subscription's upgrade is priced
    from the month in force;
  - carry an upgrade that a cancellation left uncarried into the organization's next
    subscription, so its first month is at the upgraded price.
- **Answer: closed.** The accepted window was "upgrade and cancel, once", and once is
  what made it acceptable, so the acceptance does not carry to a new subscription. The
  grace belongs to the organization: until an invoice at an immediate upgrade's price is
  paid, its next upgrade waits for its invoice. Built in the last section of this file.

**3. A subscription's pause days.** The overdue-days reason, "billing someone for the
platform's own outage is the wrong way round", was given for listing fees.

- A subscription month paid after a collection pause is dated from the cover's end, as
  every month in dunning is.
- So a subscriber who pays once collection resumes pays for days it held its
  entitlements while collection was off.
- Unlike the listing, the subscriber pays for days it used, and gets nothing free. But the
  dunning that kept those days going ran long only because of the outage.
- **Options:**
  - leave it: months stay whole and back to back, and the subscriber pays for capability
    it held;
  - date a month paid after a pause from its payment, and invoice none of the pause, as
    for listing fees.
- **Answer: it stays exactly as built, and does not contradict the listing decision.**
  The platform does not raise new charges for its own outage, and it does not discount
  a month a customer received in full. The listing case was an extra invoice raised
  after the fact for outage days. The subscription case is an ordinary month that
  happens to overlap one. The sentence stands beside both behaviours, here under
  "Dunning stops while fee collection is off" and in phase 7's evidence.

### Mutation run over the carry rule

**How it ran,** as the follow-ups' runs did (phase 7's evidence, "Listing fees pause while
fee collection is off", under "Mutation run"):

- Each mutation edits the migration or the code in a separate worktree. It runs the specs
  that should catch it with `--bail=1`, then restores the file.
- Every restore was checked byte for byte against a copy taken before the run.
- A mutation of the migration runs against a schema the integration setup rebuilds from
  the edited migration.
- The rule's own mutations ran `subscription-rules.spec.ts` first, then
  `subscription-endings.spec.ts`. The rest ran `subscription-endings.spec.ts`, and C6
  `subscriptions.spec.ts` after it.
- Both runs used their own database and Redis index, apart from the branch's. Neither
  needed a retry for the infrastructure.

**Run 1, at `995f79f`: 28 of 32 killed.**

- The baseline passed first, at `1b2407d`: unit 9 of 9, integration 83 of 83 over the
  four subscription specs, and e2e 4 of 4.
- `995f79f` adds one assertion to "Repeated", which passed on its own before the run.
- Each row names the first test that failed.

| ID   | Mutation                                                                               | Killed by                                                                      |
| ---- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| C1   | Rule: a change never waits (no carry rule)                                             | Unit: waits a month more while not carried                                     |
| C2   | Rule: a change waits only for the next month, so no month is at the upgraded price     | Unit: waits a month more while not carried                                     |
| C3   | Rule: the target is compared with the version granted, not the one standing            | Unit: waits a month more while not carried                                     |
| C18  | Rule: "cheaper" includes as dear (< to <=)                                             | Unit: any other change from the next month                                     |
| C23  | Rule: amounts in two currencies compare                                                | Unit: nothing judged across currencies                                         |
| C4   | Change: reads the earliest month granted, not the latest                               | A genuine upgrade                                                              |
| C5   | Change: always replaces the open invoice                                               | Changed back with the carrying invoice open                                    |
| C6   | Change: never replaces the open invoice                                                | "Moves nothing for a dispute…", whose voided invoice a change of plan replaced |
| C19  | Reader: the next plan is reported from the next month, ignoring the month it waits for | The accepted window                                                            |
| C22  | Upgrade: leaves a waiting change in place                                              | An upgrade over a waiting change                                               |
| C22b | Upgrade: clears the waiting change but not its month                                   | An upgrade over a waiting change                                               |
| C7   | Invoicing: a waiting change applies to the next month invoiced                         | The accepted window                                                            |
| C8   | Invoicing: a waiting change applies from the month after its own (>= to >)             | Changed back before the upgrade was carried                                    |
| C9   | Payment: paying the invoice that carries the upgrade clears the waiting change         | Changed back before the upgrade was carried                                    |
| C9b  | Payment: paying never clears a change                                                  | Changed back before the upgrade was carried                                    |
| C10  | Payment: a month invoiced at the waiting version keeps it waiting                      | A promotion ending before the next month                                       |
| C11  | Entitlements: the scheduled version whatever month it waits for (the earlier coalesce) | In the dunning of the carrying month                                           |
| C12  | Entitlements: never the scheduled version                                              | A genuine upgrade                                                              |
| C12b | Entitlements: the waiting version only after the month it waits for (<= to <)          | In the dunning of the carrying month                                           |
| C12c | Entitlements: a change with no month to wait for is never the unpaid month's version   | A genuine upgrade                                                              |
| C13  | Guard: subscription_invoices_upgrade_carried dropped                                   | The database on its own                                                        |
| C14  | Guard: no exception for a promotion that has ended (ADS-026)                           | A promotion ending before the next month                                       |
| C14a | Guard: the exception lets through a standard version of another plan                   | **Survived**, all 53 tests passing                                             |
| C14b | Guard: the exception lets through another promotion of the plan                        | **Survived**, all 53 tests passing                                             |
| C14c | Guard: the exception lets through before the promotion has ended                       | **Survived**, all 53 tests passing                                             |
| C15  | Guard: reads the earliest month granted, not the latest                                | Changed back before the upgrade was carried                                    |
| C16  | Guard: an invoice in another currency is compared by amount                            | The database on its own                                                        |
| C16b | Guard: a month granted in another currency is compared by amount                       | **Survived**, all 53 tests passing                                             |
| C17  | Guard: a month granted at the standing price counts as not carried (>= to >)           | Changed back before the upgrade was carried                                    |
| C25  | Guard: refuses an invoice as dear as the upgrade (< to <=)                             | The upgrade itself                                                             |
| C20  | Constraint: organization_subscriptions_scheduled_from_names_a_change dropped           | The database on its own                                                        |
| C21  | Revert: no refusal while a downgrade waits                                             | The revert refusal                                                             |

**The four survivors are clauses no application path reaches.** Each guards a state only a
write past the use-cases can make, so no test had made one.

- **C14a, C14b and C14c** each drop one condition of the promotion exception:
  - that the version billed is of the promotion's own plan;
  - that it is a standard version;
  - that the promotion has ended by the month's first day.

  The use-cases invoice an ended promotion's month at its own plan's standard version,
  and nothing else, so no invoice they write changed.

- **C16b** compares a month granted in one currency with a version standing in another.
  The use-cases price every plan in the billing currency, and an upgrade compares
  versions in one currency, so the two never differ.

As for U8 in the follow-ups' run, the database accepts such writes all the same. So a new
test, "The promotion exception, on its own", writes each case past the use-cases.

**Run 2, at `49f5dab`: all 4 killed.** The baseline passed first, 54 of 54. Each failed at
its own assertion: "accepted" where the guard must refuse, for the three conditions, and a
refusal where nothing may be judged, for the currency.

| ID   | Mutation                                                             | Killed by                           |
| ---- | -------------------------------------------------------------------- | ----------------------------------- |
| C14a | Guard: the exception lets through a standard version of another plan | The promotion exception, on its own |
| C14b | Guard: the exception lets through another promotion of the plan      | The promotion exception, on its own |
| C14c | Guard: the exception lets through before the promotion has ended     | The promotion exception, on its own |
| C16b | Guard: a month granted in another currency is compared by amount     | The promotion exception, on its own |

### Migration `1797530000000-SubscriptionUpgradesCarried`

Hand-written, forward-only, and reviewed line by line. It adds a column, a check, a
trigger and its function, and replaces one function, keeping its signature. It writes no
row.

**Applied to a fresh database and to populated ones, on 2026-12-15,** on one scratch
database, through the migration CLI and the test setups:

| Step                                                                                                                                                                                                        | Result                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0. Fresh, through the migration CLI                                                                                                                                                                         | All 41 migrations applied, exit 0                                                                                                                                                                                                                                                                                            |
| 1. Fresh through the e2e setup, then populated by the upgrade journey of `subscriptions.e2e-spec.ts`: an upgrade, its renewal paid at the new price, and a downgrade scheduled once the upgrade was carried | 1 subscription, 2 invoices, 2 months, 1 raise, 2 ledger postings and 95 audit events. The column, the check, the trigger and its function are present, and the entitlements read `scheduled_from`. Nothing waits. The entitlements read `paid` at the dearer version on 10 June, and `dunning` at the cheaper one on 10 July |
| 2. Reverted over that data, then applied again                                                                                                                                                              | Exit 0 both ways. Every count and both answers about the entitlements are unchanged                                                                                                                                                                                                                                          |
| 3. Fresh, populated by a downgrade waiting for an upgrade to be carried, then reverted                                                                                                                      | Refused: "Cannot revert SubscriptionUpgradesCarried1797530000000 while it holds records the earlier schema cannot: 1 downgrade(s) waiting for an upgrade to be carried." Nothing dropped: 41 migrations still applied, and every count and object unchanged                                                                  |

CI's "Migrations are reversible" step reverts the latest migration and applies it again
on an empty database.

### The matrix (the carry rule)

This pull request changes the text of ADS-021, ADS-022, ADS-024, ADS-025, FEE-012 and
FEE-021. It changes no status, and adds or removes no row.

- INV-D8's row is unchanged. Its note is in phase 7's evidence.
- Each edited cell kept its table's width, so no other row moved.

### Recorded runs (the carry rule)

Every run used this session's own databases, never the default test database:

- `pmtp_p8s2_test` with Redis index 7, for the branch;
- `pmtp_p8s4wt_test` with Redis index 8, for the mutation worktree and both mutation runs;
- `pmtp_p8s4_scratch` with Redis index 9, for the migration check.

| Run                                                                            | Result                                                                                                                                                                                 | Cause and fix                                                                                                                                                                                       |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `subscription-rules.spec.ts`                                                   | 9 of 9                                                                                                                                                                                 | —                                                                                                                                                                                                   |
| The carry rule's block, as first written                                       | 14 of 14                                                                                                                                                                               | —                                                                                                                                                                                                   |
| The forced race with the billing job, job first, as first written              | Passed, but in 3.3 seconds: the deadlock between a change of plan and the job, ended and retried                                                                                       | The lock cycle above, which predates this change. The job is now held at the outbox, after its invoice. The database's count of deadlocks was 4 before the next run and 4 after it                  |
| The five subscription specs, with `tenant-scoping-tables.spec.ts`              | 347 of 348 passed, 1 failed                                                                                                                                                            | The supply test lists every database function whose source names a subscription, and the new guard's was not on it. It is added. Its check that no trigger on a supply table calls one is unchanged |
| `subscriptions.e2e-spec.ts`                                                    | 3 of 4 passed, 1 failed                                                                                                                                                                | The new requests' `Idempotency-Key` values were shorter than the eight characters a key needs, and were refused 400. Renamed; 4 of 4 on the next run                                                |
| The carry rule's block, with the upgrade over a waiting change                 | 15 of 15                                                                                                                                                                               | —                                                                                                                                                                                                   |
| `pnpm docs:api`                                                                | Exit 0: 34 folders, 295 requests                                                                                                                                                       | The OpenAPI document and the Postman collection changed only by `nextPlanFrom`                                                                                                                      |
| The migration check                                                            | Four steps, as recorded above: fresh, populated, reverted and applied again over data, and the refusal while a downgrade waits                                                         | —                                                                                                                                                                                                   |
| The mutation worktree's baseline, at `1b2407d`                                 | Unit 9 of 9; integration 83 of 83 over `subscription-endings.spec.ts`, `subscriptions.spec.ts`, `subscription-seats.spec.ts` and `subscription-billing-off.spec.ts`; e2e 4 of 4        | —                                                                                                                                                                                                   |
| "Repeated", with the assertion that pins what stays open                       | 1 of 1                                                                                                                                                                                 | —                                                                                                                                                                                                   |
| Mutation run 1, at `995f79f`                                                   | 32 mutations: 28 killed, 4 survived                                                                                                                                                    | Each survivor now has a test: "The promotion exception, on its own"                                                                                                                                 |
| "The promotion exception, on its own"                                          | 1 of 1                                                                                                                                                                                 | —                                                                                                                                                                                                   |
| Mutation run 2, at `49f5dab`                                                   | Baseline 54 of 54. 4 mutations: all killed                                                                                                                                             | —                                                                                                                                                                                                   |
| Full run on the branch, on the final code: lint, typecheck, build, every suite | All pass: unit 2,362 of 2,362 in 81 files; integration 1,243 of 1,243 in 67 files, in 39 minutes with no restart; e2e 338 of 338 in 38 files; realtime 6 of 6, against the rebuilt app | Each suite ran alone                                                                                                                                                                                |
| gitleaks 8.30.1, over the branch's commits                                     | No leaks                                                                                                                                                                               | —                                                                                                                                                                                                   |
| `pnpm format:check`                                                            | Fails only on the untracked `docs/testing/` files                                                                                                                                      | Not this session's work, and not committed. CI checks a clean checkout. Every changed file passes prettier                                                                                          |

## The immediate upgrade, once per organization (2026-12-16)

Branch `feat/fees-upgrade-grace-per-organization`, from `main` at `fe82fba`, where the
carry rule merged. The product owner answered the carry rule's three questions and asked
for the release note, all for one pull request. The answers are in ADR-0010's "Settled
after acceptance", recorded in a commit of their own (`f10b659`) before any code.

| Item                                     | What changed                                                                                                                                             | Evidence                                                                                                           |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 1. Close the cancel-and-resubscribe loop | The immediate upgrade belongs to the organization, once until it is paid for. Migration `1797540000000`, and `immediateUpgradeAvailable` in the contract | [Below](#the-immediate-upgrade-belongs-to-the-organization-ads-021-ads-022-ads-023-ads-025)                        |
| 2. Upgrading every other month           | Accepted, as known and bounded. No code. The test that pins it stays, with the decision beside it                                                        | "What the rule leaves open", question 1, above                                                                     |
| 3. A subscriber's pause days             | They stay as built. No code. One sentence beside both behaviours, in both evidence files                                                                 | "Dunning stops while fee collection is off", above, and phase 7's "Why an overdue listing's days are not invoiced" |
| 4. The release note for v0.8.0           | A file in the repository, drawn from the "Read this first" lists of #56, #57, #58 and this one                                                           | `docs/releases/v0.8.0.md`                                                                                          |

### Read this first: the per-organization rule before production

- **The v0.8.0 release note is written, and the release workflow does not read it.**
  `docs/releases/v0.8.0.md` says how to put it on the release page once the workflow has
  published, above the body the workflow writes. Nobody has pushed a tag.
- **An honest customer meets the rule in one case: two upgrades before an invoice.** The
  first is in force at once. The second waits for the next invoice, which is at its
  price, and is in force with that month. One upgrade, paid for, never meets it.
- **The flag does not expire.** An organization that upgraded, cancelled before an
  invoice at that price was paid, and returns a year later, waits for its first
  upgrade's invoice. That is "once" held per organization, as the product owner gave it.
  Nothing here forgets it.
- **A waiting upgrade's month paid late costs the dearer price in full,** although the
  subscription held its own, cheaper version through that month's dunning until the
  payment. That is how every month in dunning is charged, and the invoice said so. It is
  recorded, not built around.
- **A chargeback of the invoice that carried an upgrade does not set the flag again.**
  The record stays carried, and the next upgrade is in force at once.
  - The chargeback itself ends the month that payment bought, and lapses the
    subscription unless a later month is paid (FEE-019, as extended on 2026-12-15).
  - So an organization could take the window again after each chargeback. Each round
    costs it a lost dispute, which finance sees and the payment provider counts.
  - This is a known limitation, not a decision. Setting the flag again on a chargeback
    is one more state, and the product owner did not ask for it. It is theirs to raise.
  - **Closed on 2026-12-18.** The product owner raised it: the chargeback sets the flag
    again. See "A chargeback gives back the courtesy it bought", at the end.
- **Nothing here reaches production before `[GATE-PSP]`.** Nobody can subscribe or change
  plan while fee collection is off (`SUBSCRIPTION_BILLING_OFF`).

### The immediate upgrade belongs to the organization (ADS-021, ADS-022, ADS-023, ADS-025)

**The decision, as the product owner gave it:**

> The window the product owner accepted was "upgrade and cancel, once". Once is what
> made it acceptable. Cancelling and subscribing again repeats it every month at the
> full difference, which is the unbounded loophole again by another door, so the
> acceptance does not carry.
>
> Make the grace belong to the organization, not the subscription. An organization that
> has already taken an immediate upgrade and not paid an invoice at the upgraded price
> does not get the next upgrade immediately: that upgrade takes effect when its invoice
> is paid. One flag, checked once. An honest customer never meets it; a repeat gamer
> pays first.

**One flag, checked once.**

- **The record.** `subscription_immediate_upgrades` holds one row for each upgrade an
  organization took at once: the subscription, the version, who and when. A row not yet
  carried is the flag. `_one_uncarried` holds one per organization, whatever its
  subscriptions.
- **The check.** `PATCH …/subscription` naming a version dearer per month reads the flag
  once (`immediateUpgradeAvailable` in `subscription-support.ts`).
  - Clear: the upgrade is in force at once, exactly as before, and is recorded.
  - Set: the upgrade waits for its invoice.
- **Carrying.** Paying an invoice carries the organization's uncarried upgrade when the
  invoice is:
  - the organization's own;
  - paid since the upgrade, and not charged back;
  - at that upgrade's price or dearer, in its currency.

  One exception, ADS-026's as the carry rule reads it: a promotion that has ended by the
  month's first day is invoiced at its plan's standard version, whatever that costs, and
  that invoice carries it. `pmtp_subscription_upgrade_carried_by` decides, and both the
  payment and the guard read it.

- **A subscription's end changes nothing in the record.** So cancelling and subscribing
  again does not reset it, and an invoice of the later subscription carries it.

**What "takes effect when its invoice is paid" means here.** The decision does not say
when within the month, so ADR-0010 records this reading:

- **A waiting upgrade is a change from the next month,** as a change to a version as
  dear or cheaper always was. `nextPlan` is the new version, `nextPlanFrom` is
  `coveredUntil`, and the next invoice is at its price. An unpaid invoice for that month
  is replaced at the new price.
- **It is in force with the month that invoice pays for:** from that month's first day
  when paid ahead, and from the payment when paid late. Never before the payment.
- **Not from the payment when it is paid ahead.** That would grant up to seven days of
  the dearer plan before its month, inside a month paid at the cheaper price. It would
  also need a raise of the month in force with no person to record it
  (`subscription_period_upgrades.recorded_by` is a user).
- **In the dunning of that month,** the subscription holds its own version, not the
  waiting one. `pmtp_organization_entitlements` keeps its signature, and leaves out a
  scheduled version dearer than the subscription's own in the same currency.
- **`null`, or naming the version in force, withdraws it,** as for any change not yet in
  force.

| Who                                                | What happens                                                                                                                                    |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| An honest customer, one upgrade                    | In force at once. The next invoice, at its price, carries it. Any later upgrade is in force at once                                             |
| An honest customer, two upgrades before an invoice | The first in force at once; the second waits for the next invoice, at its price, which carries the first                                        |
| Upgrade and cancel                                 | The accepted window, once: the month runs out on the better plan, and nothing more is charged                                                   |
| Then subscribe again and upgrade                   | It waits for its invoice. Cancelling again before paying gets nothing: the waiting upgrade never took effect                                    |
| The loop, month after month                        | The dearer plan is held unpaid once, in the first month. Every later month is at the price paid, until an invoice at the upgraded price is paid |
| A fresh trial on another plan                      | Does not reset it either. The upgrade waits for the first invoice, at the trial's end, and the trial runs out on its own version                |
| A waiting upgrade never paid                       | The subscription lapses on its own version, after the dunning sequence, and the flag stays for the next subscription                            |
| Upgrading every other month                        | Unchanged, and accepted: each upgrade follows an invoice at the price of the one before it, which carried it                                    |

**The database holds it** (migration `1797540000000-SubscriptionImmediateUpgrades`):

- **`subscription_immediate_upgrades`,** with every foreign key indexed, and its guard:
  - born uncarried, on a subscription of its own organization (`_taken`);
  - carried once, by an invoice that carries it (`_carried_at_its_price`), and whole
    (`_carried_whole`, a check);
  - otherwise never changed or deleted (`_immutable`).
- **`organization_subscriptions_upgrade_recorded`, checked at commit.** A live
  subscription stands at a version dearer, in the same currency, than its latest month
  or trial was granted at only as its organization's uncarried immediate upgrade, naming
  it and that version. So no path grants an upgrade at once without spending the flag.
- **The migration records the upgrade each live subscription holds uncarried,** so the
  check holds from the start. Production has none, because nobody can subscribe while
  fee collection is off.
- **`down` refuses while any record exists,** naming the count. Reverting would drop the
  flag, and the record of capability given before it was paid for.

**Consequences, recorded:**

- **An upgrade over a change back waits until the invoice that carries the first one is
  paid.** Until then the flag is set, so the carry rule's "an upgrade while a change back
  waits clears it" now reads: the upgrade replaces the change back, and waits for the
  next invoice. Once that invoice is paid, the flag is clear, while the change back still
  waits for its own month, as the carry rule has it. An upgrade then is in force at once
  and clears the change, month and all, as `upgrade()` clears any scheduled change.
- **Amounts in two currencies are not compared,** as everywhere else: an invoice in
  another currency carries nothing.
- **Within one subscription the flag and the carry rule agree.** While an upgrade is not
  carried, the subscription's next invoice is at its price or dearer, so paying it
  carries the flag too. Only across subscriptions can the flag outlive the carry rule's
  state, which is the point.

**The contract:**

- **Added:** `SubscriptionView.immediateUpgradeAvailable`.
- **Changed in meaning:** `PATCH …/subscription` naming a dearer version while the flag is
  set answers with `plan` unchanged, `nextPlan` the new version, `nextPlanFrom`
  `coveredUntil`, and the entitlements unchanged. Before, every dearer version was in
  force at once. The commit is marked breaking for that reason.
- No route was added or removed. The OpenAPI document and the Postman collection are
  regenerated.

### Proof of the per-organization rule

`subscription-endings.spec.ts` gains a block of 15 tests, "the immediate upgrade belongs
to the organization, once until it is paid for". The spec holds 69 tests, against the
carry rule's 54. Two of the 15, and two probes in the last two, were added after the
first mutation run, for what its survivors showed the block left open (below).

| Test                                              | What it proves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The honest customer                               | Upgraded on 10 May, in force at once. June, at the upgraded price, is paid and carries it: `immediateUpgradeAvailable` turns back to true. A second upgrade on 10 June is in force at once. Each record names its subscription, version and instant; the upgrade's audit names its record, and the payment's the one it carried                                                                                                                                                                                                                                           |
| Cancelled and subscribed again                    | Upgraded at once on 4 May and cancelled; May runs out on the better plan. Subscribed again on 3 June: the flag is still set. The upgrade on 4 June waits: `plan` cheap, `nextPlan` dear from 3 July, nothing raised, the audit marked `upgradeWaitsForInvoice`. July is invoiced at its price; paid ahead, the dearer plan is held from 3 July at 00:00, not before. The later subscription's invoice carries the earlier one's record                                                                                                                                    |
| The loop                                          | May: upgraded at once and cancelled. June and July: subscribed again, upgraded and cancelled, each upgrade waiting and never in force. One record, ever, still not carried, and every month at the cheaper price. August: the upgrade's invoice paid, in force with September, and the flag clear                                                                                                                                                                                                                                                                         |
| A fresh trial                                     | A trial on another plan after the window: the flag is still set. The upgrade waits for the first invoice, at the trial's end, at its price; the trial runs out on its own version                                                                                                                                                                                                                                                                                                                                                                                         |
| Two upgrades before an invoice                    | The second waits: `nextPlanFrom` 3 June, nothing raised for it. June at the dearer price carries the first; the dearer plan is held from 3 June                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Over a change back, once carried                  | Upgraded on 10 May and changed back on 11 May: the change back waits for 3 July, under the carry rule. June, at the upgraded price, is paid, and the flag is clear while the change back still waits. An upgrade on 10 June is in force at once and clears the change, version and month: both columns are null in the database. July is invoiced at its price. Two records, the first carried                                                                                                                                                                            |
| A waiting upgrade withdrawn                       | By `null`, and by naming the version in force: each time the open June invoice is replaced at the price in force. Paid at the first upgrade's price, the flag clears, and the next upgrade is in force at once                                                                                                                                                                                                                                                                                                                                                            |
| Paid late                                         | Through June's dunning, on days 0 and 3, the subscription holds its own version, not the waiting one. Paid on day 3, the dearer version is in force from the payment, and June is paid at the dearer price, as invoiced                                                                                                                                                                                                                                                                                                                                                   |
| A change as dear, in dunning                      | A change to another version at the same monthly price waits for June, as before, and is not an upgrade: the flag stays clear and nothing is recorded. June unpaid, on day 0 of its dunning the subscription holds the new version. Only a version dearer than its own waits for the payment                                                                                                                                                                                                                                                                               |
| Never paid                                        | Days 0, 3 and 7 hold the subscription's own version. It lapses on day 14 to the baseline, and the flag stays set: the next subscription's upgrade waits                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Two upgrades at once, in rounds                   | Six organizations, each asking for two upgrades at the same moment. One record each. Whichever came first is in force; the other waits, as an upgrade or, being cheaper, under the carry rule                                                                                                                                                                                                                                                                                                                                                                             |
| Racing the payment that carries, forced both ways | Held on the subscription's row. The payment first: it carries the flag, and the upgrade is in force at once. The upgrade first: it waits, June is reissued at its price, and the payment for the void invoice goes to finance. Paid, the reissued invoice carries the flag                                                                                                                                                                                                                                                                                                |
| The promotion exception                           | An upgrade to a promotion ending 31 May is carried by June at the plan's standard version, cheaper than the promotion. Asked of the database directly, not by a promotion of another plan, not by one still running, and not by a month billed at another promotion of the plan                                                                                                                                                                                                                                                                                           |
| The record, on its own                            | Written past the use-cases: a second uncarried record, one born carried, one on another organization's subscription, a delete and three edits are refused. Carrying is refused by an unpaid invoice, one paid before the upgrade, another organization's, a cheaper one, one in another currency, and one charged back; accepted at the price or dearer, and only whole. A carried record is never carried again or uncarried. A carry that also changes the version the record names, or when it was taken, is refused as an edit, though the invoice would carry either |
| The commit check, on its own                      | A live subscription moved to a dearer version past the use-cases is refused at commit with no record, with one for another version, with one naming another subscription, and with one already carried; accepted with its organization's uncarried record. The migration reverts with no record, and refuses by name with two. Moved to a version in another currency, dearer by amount than the month last granted, it is accepted, though no record names that version: amounts in two currencies are not compared                                                      |

**Elsewhere:**

- **`subscriptions.e2e-spec.ts`**, over HTTP: `immediateUpgradeAvailable` is true at
  subscribing, false after an upgrade, and true once the renewal at the upgraded price is
  paid. A new test cancels after an upgrade, subscribes again, and asks for the upgrade:
  the response keeps `plan`, names `nextPlan` from 3 July, replays under its key, and the
  upgrade is in force from 3 July once its invoice is paid.
- **`subscriptions.spec.ts`** lists every database function whose source names a
  subscription. It gains the three new ones. Its check that no trigger on a supply table
  calls one is unchanged.
- **`tenant-scoping-tables.spec.ts`** proves the new organization-owned table like every
  other: a fixture record per organization, read and written only inside its scope. It
  is listed in `eslint-rules/organization-owned-entities.json`.

### Tests changed by the rule

Three tests asserted a second upgrade in force at once, before any invoice at the first
one's price. The rule changed, so each was rewritten. No assertion of what each test
proves was loosened.

- **"Raised twice, a month runs on each version from its own upgrade"** (the follow-ups).
  It now pays June, at the first upgrade's price, between the two upgrades. May is still
  raised twice, each from its own instant, and June is raised with it.
- **"Upgraded twice and changed back to the version between"** (the carry rule). The same:
  June is paid at the middle version between the upgrades. The next invoice after the
  second upgrade is at the dearest, July, and the change back waits for August.
- **"An upgrade while a change back waits"** (the carry rule). Its upgrade now waits:
  `plan` stays, `nextPlan` is the new version from 3 June, nothing waits for 3 July, and
  June is at the new upgrade's price, as before. Paid in advance, the new version is held
  from 3 June. Retitled to say so.
  - Its comment said, until the first mutation run, that an upgrade over a change back
    could no longer be in force at once. It can, once the invoice that carries the first
    upgrade is paid. The comment now says so, and "Over a change back, once carried"
    proves it.
- **The helper that writes an ending as the first rule of 2026-12-15 did** now also writes
  the record the migration leaves for such a subscription. Without it the commit check
  refuses the state the migration would have recorded. The three tests that use it are
  unchanged.
- **"Repeated"** keeps its assertion that July runs on the dearer plan. Its comment now
  records the product owner's acceptance, and the trigger for revisiting it.

### Mutation run over the per-organization rule

**How it ran,** as the carry rule's run did:

- 42 mutations of the four files that hold the rule: the migration, the use-cases,
  the payment, and `subscription-support.ts`. Each edit was checked to apply exactly
  once.
- Each ran in a separate worktree, on its own database and Redis index, apart from the
  branch's. Every file was restored after each mutation and checked byte for byte
  against a copy taken before the run.
- A mutation of the migration runs against a schema the integration setup rebuilds from
  the edited migration.
- **First pass:** the rule's block, with `--bail=1`, so a killed mutation stops at its
  first failing test, which each row names.
- **A survivor of the first pass runs again,** without bail or filter, against every
  subscription spec:
  - `subscription-rules.spec.ts`;
  - the four integration specs: `subscription-endings`, `subscriptions`,
    `subscription-seats` and `subscription-billing-off`;
  - `subscriptions.e2e-spec.ts`.

**Run 1, at `62053dc`: 36 of 42 killed by the block, then 13 tests.**

- **The baseline.** Its first run passed 96 of 97 integration tests. The one that failed
  was a 60-second timeout in `truncateAll`, before a dunning test of
  `subscriptions.spec.ts`, just after Postgres recovered from the restart of 10:35.
  Run again: unit 9 of 9, integration 97 of 97, and e2e 5 of 5.
- **Postgres crash-restarted three times during the run:** at 11:32 and 11:42 under M9,
  and at 12:03 under M10. Each time it was in recovery for 8 to 14 minutes. The runner
  waited for it and ran the mutation again, three retries in all, and none was left
  unresolved. Both mutations were killed on the run that completed.

| ID   | Mutation                                                                                       | Killed by                                                     |
| ---- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| G1   | Change: never checks the flag, so every upgrade is taken at once                               | Cancelled and subscribed again                                |
| G2   | Change: the flag always reads as set, so every upgrade waits                                   | The honest customer                                           |
| G3   | Upgrade: records no immediate upgrade                                                          | The honest customer                                           |
| G3b  | Upgrade: records no immediate upgrade, and the commit check is dropped                         | The honest customer                                           |
| G4   | Payment: never carries the flag                                                                | The honest customer                                           |
| G5   | Payment: carries on any paid invoice, without asking the database                              | Cancelled and subscribed again                                |
| G5b  | Payment: carries on any paid invoice, and the guard no longer checks the price                 | Cancelled and subscribed again                                |
| G6   | Reader: always reports an immediate upgrade available                                          | The honest customer                                           |
| G7   | Change: checks the flag on the current subscription only                                       | Cancelled and subscribed again                                |
| G7b  | Change: the flag per subscription, in the gate and the database (the design the rule replaced) | Cancelled and subscribed again                                |
| G8   | Payment: carries only by an invoice of the subscription the upgrade was taken on               | Cancelled and subscribed again                                |
| G9   | Flag: counts every immediate upgrade, carried or not                                           | The honest customer                                           |
| C22  | Upgrade: leaves a waiting change in place (#58's C22, again)                                   | **Survived**: the block's 13, then all 111 subscription tests |
| C22b | Upgrade: clears the waiting change but not its month (#58's C22b, again)                       | **Survived**: the block's 13, then all 111 subscription tests |
| M1   | Flag: subscription_immediate_upgrades_one_uncarried dropped                                    | The record, on its own                                        |
| M2a  | Guard: a record may be born carried                                                            | The record, on its own                                        |
| M2b  | Guard: a record may name another organization's subscription                                   | The record, on its own                                        |
| M3   | Guard: a record may be deleted                                                                 | The record, on its own                                        |
| M4a  | Guard: a carry may also change the record's other columns                                      | **Survived**: the block's 13, then all 111 subscription tests |
| M4b  | Guard: a record may be carried twice                                                           | The record, on its own                                        |
| M4c  | Guard: an update that carries nothing is not refused as a change                               | The record, on its own                                        |
| M5   | Guard: no price check on a carry                                                               | The record, on its own                                        |
| M6   | Carried by: an invoice need not be paid (status clause dropped)                                | **Survived**: the block's 13, then all 111 subscription tests |
| M7   | Carried by: an invoice paid before the upgrade carries it                                      | The record, on its own                                        |
| M8   | Carried by: a charged-back invoice carries it                                                  | The record, on its own                                        |
| M9   | Carried by: amounts in two currencies compare                                                  | The record, on its own                                        |
| M10  | Carried by: another organization's invoice carries it                                          | The record, on its own                                        |
| M11  | Carried by: an invoice at exactly the upgraded price does not carry it (>= to >)               | The honest customer                                           |
| M12  | Carried by: no exception for a promotion that has ended (ADS-026)                              | The promotion exception                                       |
| M13a | Carried by: the exception lets another plan's standard version carry it                        | The promotion exception                                       |
| M13b | Carried by: the exception lets another promotion of the plan carry it                          | The promotion exception                                       |
| M13c | Carried by: the exception applies before the promotion has ended                               | The promotion exception                                       |
| M14  | Entitlements: an upgrade waiting for its invoice is held in the dunning of its month           | Paid late                                                     |
| M14b | Entitlements: a waiting change as dear as the own version is not held either (> to >=)         | **Survived**: the block's 13, then all 111 subscription tests |
| M15  | Commit check: organization_subscriptions_upgrade_recorded dropped                              | The commit check, on its own                                  |
| M16  | Commit check: a record of another version will do                                              | The commit check, on its own                                  |
| M17  | Commit check: a record on another subscription of the organization will do                     | The commit check, on its own                                  |
| M18  | Commit check: a carried record will do                                                         | The commit check, on its own                                  |
| M19  | Commit check: reads the earliest month granted, not the latest                                 | The honest customer                                           |
| M19b | Commit check: a month granted in another currency is compared by amount                        | **Survived**: the block's 13, then all 111 subscription tests |
| M19c | Commit check: a month granted at the standing price needs a record too (< to <=)               | The honest customer                                           |
| M20  | Revert: no refusal while an immediate upgrade is recorded                                      | The commit check, on its own                                  |

**Six survived the block, and then all 111 subscription tests.**

- **M6 is equivalent.** It drops the clause that the invoice is paid from
  `pmtp_subscription_upgrade_carried_by`. The function still asks that the invoice was
  paid since the upgrade. `subscription_invoices_paid_complete` holds that an invoice
  has a payment instant only when it is paid, so no invoice the clause would refuse
  reaches it. The clause stays, because it states the rule.
- **C22 and C22b are #58's two mutations of `upgrade()`,** which clears a waiting change
  and its month.
  - The carry rule's test of them, "An upgrade while a change back waits", now waits
    under this rule. So nothing reached an upgrade over a change back with the flag
    clear.
  - The evidence said that could no longer happen, and was wrong. Once the invoice that
    carries the first upgrade is paid, the flag is clear, while the change back still
    waits for its own month.
  - A new test, "Over a change back, once carried", does exactly that. "Consequences,
    recorded" above and the old test's comment now say so.
- **M4a lets a carry change the record's other columns.** No probe carried and changed
  in one statement. Two probes in "The record, on its own" now do: one changes the
  version, the other the instant.
- **M14b makes a change as dear as the version in force wait for the payment too.** No
  test had such a change waiting through an unpaid month. A new test, "A change as dear,
  in dunning", has one.
- **M19b compares a month granted in another currency by amount, in the commit check.**
  The use-cases price every plan in the billing currency, so no path made the two
  differ, as with C16b in the carry rule's run. A probe in "The commit check, on its
  own" moves a subscription to a version in another currency, past the use-cases.

**Run 2, at `5162671`: the five killed, and M6 survives as equivalent.**

- The baseline passed first: unit 9 of 9, integration 99 of 99 over the four
  subscription specs, and e2e 5 of 5.
- Each mutation was killed by the test or probe written for it, at its own assertion.
- Postgres held throughout: no retry.

| ID   | Mutation                                                                               | Killed by                                                                                                              |
| ---- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| C22  | Upgrade: leaves a waiting change in place (#58's C22, again)                           | Over a change back, once carried: the change back is still there after the upgrade                                     |
| C22b | Upgrade: clears the waiting change but not its month (#58's C22b, again)               | Over a change back, once carried: the upgrade is refused by `organization_subscriptions_scheduled_from_names_a_change` |
| M4a  | Guard: a carry may also change the record's other columns                              | The record, on its own: a carry that also changes the version is accepted                                              |
| M6   | Carried by: an invoice need not be paid (status clause dropped)                        | **Survived**, as equivalent: the block's 15, then all 113 subscription tests                                           |
| M14b | Entitlements: a waiting change as dear as the own version is not held either (> to >=) | A change as dear, in dunning: the subscription holds its own version, not the new one                                  |
| M19b | Commit check: a month granted in another currency is compared by amount                | The commit check, on its own: the move to a version in another currency is refused                                     |

### Migration `1797540000000-SubscriptionImmediateUpgrades`

Hand-written, forward-only, and reviewed line by line. It adds:

- the table, with an index on every foreign key and the partial unique index that is the
  flag;
- the guard on the table, and its function;
- the function that decides what carries a record;
- the constraint trigger checked at commit, and its function;
- the backfill.

It replaces one function, `pmtp_organization_entitlements`, keeping its signature.

**Applied to a fresh database and to populated ones, on 2026-12-16,** on one scratch
database, through the migration CLI and the test setups. Each populated step built the
earlier schema with `main`'s code at `fe82fba`, in a worktree of its own, and populated
it with that code's own tests. This branch's migration then ran over the data.

| Step                                                                                                                                                                                      | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0. Fresh, through the migration CLI                                                                                                                                                       | All 42 migrations applied, exit 0. The table, the commit check, the function that carries, and the new entitlements function are present                                                                                                                                                                                                                                                                                                                                                                   |
| 1. Populated at the earlier schema by "A month paid in advance": June paid at the cheaper version, then an upgrade on 30 May. Migrated                                                    | One live subscription standing at 25000, its latest month granted at 5000: an upgrade no invoice has carried. The migration recorded it: to the 25000 version, taken at 30 May 09:00, the raise's instant, by the subscriber, not carried. Every count, and the entitlements on 15 June (`paid`) and 10 July (`dunning`), unchanged. The subscription updated and committed. Moved past the use-cases to a dearer version written in the same transaction: refused at commit, and the version went with it |
| 1b. Reverted over that data                                                                                                                                                               | Refused: "Cannot revert SubscriptionImmediateUpgrades1797540000000 while it holds records the earlier schema cannot: 1 immediate upgrade(s)." Nothing dropped: 42 migrations still applied, and every object, count and the record unchanged                                                                                                                                                                                                                                                               |
| 2. Populated at the earlier schema by "Reads where the cover ends": an ending written as the first rule of 2026-12-15 wrote one, its fresh month unpaid. Migrated, then reverted          | Recorded from the ending: taken at the ending's instant, by the subscriber, not carried. The entitlements on 20 May (`dunning` at 25000) unchanged. The subscription updated, the move past the use-cases refused, and the revert refused by name, as in 1 and 1b                                                                                                                                                                                                                                          |
| 3. Populated at the earlier schema by the e2e upgrade journey: an upgrade, its renewal paid at the new price, and a downgrade scheduled. Migrated, reverted over that data, applied again | Nothing recorded: the upgrade is carried. The revert and the second run both exited 0. Every count, and the entitlements on 10 June (`paid` at 25000) and 10 July (`dunning` at 5000), unchanged each way                                                                                                                                                                                                                                                                                                  |

CI's "Migrations are reversible" step reverts the latest migration and applies it again
on an empty database.

### The matrix (the per-organization rule)

This pull request changes the text of four rows: ADS-021, ADS-022, ADS-024 and ADS-025. It
changes no status, and adds or removes no row.

- **ADS-021 and ADS-024:** an upgrade waiting for its invoice is not held in its month's
  dunning, only once paid.
- **ADS-022:** the immediate upgrade is the organization's, once until an invoice at its
  price is paid. Its tests name the rule's block, 15 tests.
- **ADS-025** no longer asks whether upgrading every other month, or cancelling and
  subscribing again, may repeat the window. It records both answers of 2026-12-16, and
  names the tests of the second.
- Each edited cell kept its table's width, so no other row moved.

### Recorded runs (the per-organization rule)

Every run used this session's own databases, never the default test database:

- `pmtp_p8s2_test` with Redis index 7, for the branch;
- `pmtp_p8s4wt_test` with Redis index 8, for the mutation worktree and both mutation runs;
- `pmtp_p8s4_scratch` with Redis index 9, for the migration check.

**The local Postgres crash-restarted six times during this work,** under memory pressure
on the host: at 10:13, 10:35, 11:32, 11:42, 12:03 and 13:48, each followed by 6 to 15
minutes of recovery. No failure below was in the code. Each was run again once Postgres
had recovered, and passed. CI, on a clean machine, is the authority.

| Run                                                                                                     | Result                                                                                                                                                                                                         | Cause and fix                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `subscription-endings.spec.ts`, first run with the rule                                                 | 48 of 54 passed, 6 failed                                                                                                                                                                                      | Three tests asserted a second upgrade in force at once before any invoice, and three used the helper that writes the first rule's ending, which left a state the commit check refuses. Rewritten as "Tests changed by the rule" says: 6 of 6 on the next run                                                                                                |
| The rule's block, as first written                                                                      | 11 of 12 passed, 1 failed                                                                                                                                                                                      | "The record, on its own" signed in a second subscriber after moving the clock, and the officer's token, issued at the start, had expired. Signed in before; 1 of 1                                                                                                                                                                                          |
| The three affected integration files, with the promotion exception and the carried record's probe added | 20 failures: "Connection terminated unexpectedly" and "the database system is in recovery mode", then 57P03 for two whole files                                                                                | Postgres restarted at 10:13 while eslint ran beside it. Run again alone once it had recovered: 67 of 67, 25 of 25 and 270 of 270                                                                                                                                                                                                                            |
| `subscriptions.e2e-spec.ts`                                                                             | 5 of 5                                                                                                                                                                                                         | —                                                                                                                                                                                                                                                                                                                                                           |
| `pnpm docs:api`                                                                                         | Exit 0: 34 folders, 295 requests                                                                                                                                                                               | The OpenAPI document and the Postman collection changed only by `immediateUpgradeAvailable` and two descriptions                                                                                                                                                                                                                                            |
| The migration check                                                                                     | Four steps, as recorded above                                                                                                                                                                                  | Postgres restarted during step 0, at 10:35, and was in recovery until 10:50. The step waited for it and completed                                                                                                                                                                                                                                           |
| The mutation worktree's baseline, at `62053dc`                                                          | First run: 96 of 97 integration tests passed. A 60-second timeout in `truncateAll`, before a dunning test of `subscriptions.spec.ts`                                                                           | Just after that recovery, the tests beside it ran up to ten times slower than in the branch's run that morning. Run again: unit 9 of 9, integration 97 of 97, e2e 5 of 5                                                                                                                                                                                    |
| Mutation run 1, at `62053dc`                                                                            | 36 of 42 killed by the block. The six survivors passed all 111 subscription tests                                                                                                                              | Postgres restarted at 11:32, 11:42 and 12:03; three retries, all resolved. M6 is equivalent; tests and probes for the other five are in `5162671`                                                                                                                                                                                                           |
| The rule's block with those tests, first run                                                            | 5 of 15 passed, 10 failed: 60-second timeouts, a deadlock in `truncateAll`, then "Connection terminated unexpectedly"                                                                                          | The first five ran up to eight times slower than on the next run, and the sixth timed out. The next test's `truncateAll` deadlocked against the statements of the test its timeout had abandoned, still running on the server. Postgres crashed at 13:48 and was in recovery until 14:04. Run again once it had accepted connections for a minute: 15 of 15 |
| Mutation run 2, at `5162671`                                                                            | The baseline: unit 9 of 9, integration 99 of 99, e2e 5 of 5. C22, C22b, M4a, M14b and M19b killed by the block, each at its own assertion. M6 survived the block and all 113 subscription tests, as equivalent | Postgres held: no retry                                                                                                                                                                                                                                                                                                                                     |
| Full run on the branch, on the final code: lint, typecheck, build, every suite                          | All pass: unit 2,362 of 2,362 in 81 files; integration 1,262 of 1,262 in 67 files, in 36 minutes with no restart; e2e 339 of 339 in 38 files; realtime 6 of 6, against the rebuilt app                         | Each suite ran alone                                                                                                                                                                                                                                                                                                                                        |
| gitleaks 8.30.1, over the branch's commits and the documents of the last                                | No leaks                                                                                                                                                                                                       | —                                                                                                                                                                                                                                                                                                                                                           |
| `pnpm format:check`                                                                                     | Every tracked file passes. Three files fail, all in `docs/testing/`, which is untracked and not this branch's                                                                                                  | CI checks out only tracked files                                                                                                                                                                                                                                                                                                                            |

## A chargeback gives back the courtesy it bought (2026-12-18)

Branch `feat/product-owner-answers`. The product owner closed the limitation recorded
under "Read this first: the per-organization rule before production": **a chargeback on
the invoice that cleared the immediate-upgrade flag sets the flag again. The money came
back, so the courtesy it bought goes back too.** Same shape as FEE-019: a record beside
the payment rather than an edit, proven by concurrent transactions in both orders and a
mutation run. ADR-0010's "Settled after acceptance" records the decision.

### Read this first

- **This changes no contract.** `immediateUpgradeAvailable` already reads the flag; after
  such a chargeback it reads `false` until an invoice at the upgraded price is paid.
- **Nothing reaches production before `[GATE-PSP]`.** Nobody can subscribe while fee
  collection is off.
- **Where the decision is silent, this is how it is read.** Each is the product owner's
  to revisit:
  - _An invoice already paid can carry the upgrade given back._ If the organization paid
    a month at the upgraded price after taking the upgrade, and that month carries no
    other upgrade, it carries the one given back at once, and the flag stays clear. That
    is the carry rule as it stands, read again without the charged-back invoice, and it
    makes a payment and the chargeback end the same way in either order.
  - _One month pays for one courtesy._ An invoice carries at most one upgrade
    (`subscription_immediate_upgrades_one_per_invoice`). Until now only one upgrade could
    wait to be carried, so this was true already, and no row breaks it.
  - _The flag is one per organization, and courtesies are not counted._ If the flag is
    already set when the chargeback comes, by an upgrade taken since the charged-back
    invoice paid for the first, it stays set and nothing more is recorded. One invoice at
    the upgraded price then clears it, as for any flag. The bound: one extra courtesy per
    lost dispute, which is itself a chargeback finance sees.
- **The chargeback notice to the organization is unchanged.** It does not say that the
  next upgrade will wait; the subscription view does.

### What is built

| Piece                                                                                   | What it does                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `reinstates_id`, `reinstated_by_chargeback_id`, `reinstated_at`                         | A row recorded again names the row whose carry the chargeback undid, and the chargeback. The carried row is never edited                                                                                                                   |
| `pmtp_subscription_immediate_upgrades_guard`                                            | A row recorded again keeps the undone row's organization, subscription, version, instant and person, sits only beside the chargeback of the invoice that carried it, and is born uncarried or carried by an invoice the carry rule accepts |
| `_reinstated_once`, `_reinstated_by_one`                                                | A carry is undone once, by one chargeback                                                                                                                                                                                                  |
| `_one_per_invoice`                                                                      | An invoice carries one upgrade                                                                                                                                                                                                             |
| `subscription_chargebacks_upgrade_reinstated`                                           | At commit: a chargeback of the invoice that carried an upgrade has recorded it again, unless the organization's flag is set already                                                                                                        |
| `recordUpgradeAgain`, in `ApplySubscriptionPaymentUseCase`                              | Called by the chargeback after the reversal and before the audit record, which names the row (`immediateUpgradeRecordedAgain`)                                                                                                             |
| `lockUpgradeFlag` (`pg_advisory_xact_lock` on the organization)                         | Taken after the subscription's lock by the payment before it carries, the chargeback before it records, and the upgrade before it reads the flag                                                                                           |
| `subscription_chargebacks_upgrade_reinstated`, `_one_uncarried` in the retried refusals | Backstops: an event applied again meets what the other writer committed                                                                                                                                                                    |

**Why the lock.** The chargeback takes the lock of the subscription the charged-back
invoice belongs to; a payment or an upgrade takes its own. After a cancellation and a new
subscription they are different rows, so nothing else orders them. Without the flag's
lock, a payment of the new subscription's first invoice and the chargeback of the old one
each read the flag blind to the other: the chargeback records the upgrade uncarried
because the payment is not committed, and the payment carries nothing because the record
is not. The flag then stays set although a month at the upgraded price was paid. The
mutation run below shows exactly that.

The lock order is unchanged: the organization's row, where the use-case takes it, then
the subscription's, then the flag's. Nothing holding the flag's lock waits on a
subscription or an organization.

### Proof

`subscription-endings.spec.ts`, "a chargeback gives back the courtesy its payment
bought", 10 tests:

| Test                                                          | What it proves                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Charged back, the invoice gives the flag back                 | The carried row is untouched; the row recorded again matches it and names the chargeback; the audit record names it; subscribed again, the next upgrade waits; its invoice at the upgraded price carries it                                                                                                                           |
| A month at the upgraded price already paid carries it         | Born carried by July, which carried nothing; the flag stays clear                                                                                                                                                                                                                                                                     |
| One month pays for one courtesy                               | July carried a later upgrade, so it does not carry the one given back: the flag is set                                                                                                                                                                                                                                                |
| The flag is one per organization                              | Set by a later upgrade when the chargeback comes: it stays set, and nothing more is recorded                                                                                                                                                                                                                                          |
| Forced: the payment reads the flag first                      | On two subscriptions. The chargeback then finds the payment and records the upgrade carried by it                                                                                                                                                                                                                                     |
| Forced: the chargeback reads the flag first                   | The payment then finds the row recorded again and carries it. The same end as the order before                                                                                                                                                                                                                                        |
| Forced: the upgrade reads the flag first                      | In force at once; the chargeback finds the flag set and records nothing more                                                                                                                                                                                                                                                          |
| Forced: the chargeback reads the flag first, then the upgrade | The upgrade finds the flag set and waits for its invoice                                                                                                                                                                                                                                                                              |
| The database, on its own                                      | A second recording, one not as taken, one beside a chargeback of another invoice, one born carried by a charged-back invoice, a second carry for one invoice, and an edit or delete are each refused; with the use-case's recording switched off, the chargeback is refused at commit (`subscription_chargebacks_upgrade_reinstated`) |
| The migration                                                 | Will not revert while a row recorded again exists, and says why. Reverted and applied again over a database holding two undone carries, it records each exactly as the application did                                                                                                                                                |

**How the forced orders are forced.** A third connection holds `audit_events` in
`SHARE` mode. Every writer reaches its first audit record just after reading the flag.
The first transaction is let in and seen waiting there; the second is let in and seen
waiting either at the flag's lock or, were the lock not taken, at the audit trail too,
having read the flag blind. Then the holder commits.

### Mutation run

Each mutation was applied to the working tree alone and the block run; each was undone
before the next.

| Mutation                                                     | Result                                                                                                                                        |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| M1: the chargeback records nothing again                     | Killed: 8 of 10 fail. The two that pass are the cases where nothing is recorded: the flag already set, and the upgrade reading the flag first |
| M2: `lockUpgradeFlag` takes no lock                          | Killed: both forced orders of a payment against the chargeback fail, the flag left set with a month at the upgraded price paid                |
| M3: no `subscription_chargebacks_upgrade_reinstated` trigger | Killed: the database test, its chargeback accepted with nothing recorded; and the migration test, whose `down` no longer matches              |

M2 leaves the two forced orders of an upgrade against the chargeback passing, as it
should: there the second writer's insert waits on `_one_uncarried`, which refuses it once
the first commits, and the retry meets what the first wrote. The lock spares that retry;
the index is the guarantee.

### Tests changed by the rule

Two existing tests changed. Neither lost a case.

- **`subscription-endings.spec.ts`, "the database holds one immediate upgrade not carried
  per organization…".** Its last step charged June back and then showed June could carry
  no fresh upgrade. It assumed the chargeback left no row waiting, which was the
  limitation now closed: the fresh row met `_one_uncarried`, the flag the chargeback gave
  back, before the carry could be refused. The step now proves the same thing on that
  row: June cannot carry the upgrade its own chargeback gave back
  (`_carried_at_its_price`). It also asserts that the given-back row exists, beside the
  untouched one, and that a fresh row is now a second flag (`_one_uncarried`).
- **`subscriptions.spec.ts`, "nothing that decides a listing's visibility reads a
  subscription…".** It lists every database function that names a subscription, so a new
  one is seen. `pmtp_subscription_chargeback_upgrade_reinstated` is added to the list. The
  query after it, unchanged, proves no supply table's trigger calls any of them.

### Migration `1797600000000-SubscriptionUpgradeChargebacks`

- Adds the three columns, the guard's new cases, the two unique constraints, the unique
  index and the commit-time trigger.
- Records again every carry a chargeback had undone before it, in the order the
  chargebacks were recorded, read exactly as the application reads one now. The test
  above proves it on a populated database. Production and staging have none: nobody can
  subscribe while fee collection is off.
- `down` refuses while any row recorded again exists, rather than drop the record, and
  says why.

### The matrix

ADS-022's text records the rule, its migration and its tests. No status changes:
ADS-022 was `verified`, and its new clause is proven here.
