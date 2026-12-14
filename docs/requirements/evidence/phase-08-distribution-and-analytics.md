# Phase 8 evidence: storefronts, advertising, subscriptions, partners, referrals, analytics

Requirements: ADS-001 to ADS-030, PRT-001 to PRT-031, ANL-001 to ANL-025, ADM-012 to
ADM-033. Invariants: INV-E1 to INV-E6.

**Slice 1 only (storefronts, ADS-001 to ADS-006) is built.** Advertising, subscriptions,
partners, referrals and analytics are not started. Slice 1 closes no invariant item.

Every ADS row here is marked † in the traceability matrix. Its requirement text is
reconstructed from section 1 of the phase 8 prompt, because `SRS-PMTP-001` is not in this
repository. Check the rows against the SRS.

## Read this first: what a human should know before this reaches production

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

## Guards removed: what fails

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

## Decisions a human might have made differently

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

## Migration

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

## Recorded runs

All runs used this session's own databases (`pmtp_p8s1_test`, a scratch
`pmtp_p8s1_scratch`, Redis indexes 8 and 9), never the default test database.

| Run                                                                    | Result                       | Cause and fix                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Baseline `pnpm test:integration`, before any change                    | passed                       | —                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `pnpm verify` 1, after rebasing onto `f9e2397`                         | 1 integration failure in 981 | `tenant-scoping-tables.spec.ts`: the four storefront tables were in the lint list but had no scoping proof. Proofs and fixture rows were added. The failure is deterministic: the pre-fix spec, re-run on the fixed code, fails the same assertion (221 passed, 1 failed). It was not a flaky retry.                                                                                                                             |
| `pnpm verify` 2                                                        | 7 e2e failures in 313        | `identity-authorization.e2e-spec.ts`: the four public storefront reads were not on the allowlist of operations open without a session; added, each with its reason. `organization-authorization.e2e-spec.ts`: the storefront routes had no cross-organization case; the prefix was listed with the later phases, and `storefronts.e2e-spec.ts` now proves the denial on every storefront route, taken from the OpenAPI document. |
| `pnpm verify` 3                                                        | **passed**                   | unit 2,059 of 2,059; integration 997 of 997; e2e 314 of 314; realtime 6 of 6                                                                                                                                                                                                                                                                                                                                                     |
| `pnpm verify` 4, after rebasing onto `dbee56a` (#43, prompt docs only) | **passed**                   | unit 2,059 of 2,059; integration 997 of 997; e2e 314 of 314; realtime 6 of 6                                                                                                                                                                                                                                                                                                                                                     |
