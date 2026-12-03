# Phase 2 evidence: organizations, mandates and verification

Recorded runs for the traceability matrix's `verified` rows: the command, where it ran,
and what it printed. A row is `verified` only if the test named against it appears here as
passing.

## Read this first: what phase 2 does not close

The phase 2 prompt asks for an end-to-end test that grants a mandate, **publishes under
it**, revokes it and confirms the listing's withdrawal, and INV-D2 speaks of withdrawing
dependent listings. The phase 3 prompt, as amended on `main` by PR #13, says phase 2 may
create a `properties` table carrying identity and ownership only, and must not model
publication state anywhere. Those two cannot both be satisfied, so phase 2 builds no listing,
no published or withdrawn state, and no stub or fake standing in for one, and proves INV-D2
and INV-D3 at the boundary it owns: the authority and eligibility queries, and the outbox
events they emit. The listing-withdrawal half of INV-D2 closes in phase 3. The test that
must close it is named in the slice that records INV-D2 below.

## Slice 1: organizations, memberships, staff roles, and tenant scoping

**Command:** `pnpm verify` (format, lint, types, build, unit, integration, end-to-end).
**Where:** branch `feat/organizations-trust` on `a8e86d9` plus this slice, macOS, Node
22.17.0, PostgreSQL 16 (`postgis/postgis:16-3.4`), Redis 7. **Result:** exit 0.

| Suite       | Files | Tests | Duration |
| ----------- | ----- | ----- | -------- |
| unit        | 24    | 654   | 1.3s     |
| integration | 17    | 262   | 56.9s    |
| end-to-end  | 10    | 91    | 27.2s    |

New in this slice:

```
unit         src/modules/organizations/domain/organizations-domain.spec.ts         45
unit         src/modules/authorization/domain/policies/organization.policies.spec.ts 132
unit         test/unit/tenant-scoped-access-rule.spec.ts                    27
integration  test/integration/organizations.spec.ts                         19
integration  test/integration/tenant-scoping-tables.spec.ts                 30
e2e          test/e2e/organizations.e2e-spec.ts                             3
e2e          test/e2e/organization-authorization.e2e-spec.ts               16
```

The migration `1796240000000-OrganizationsAndMemberships` was applied to a fresh database
(the suites' global setup), to the seeded development database, then reverted and applied
again; `pnpm db:seed` ran cleanly after it.

| Evidence                                                       | Test                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The lint rule makes the bypass unreachable (ORG-006, ADR-0008) | `tenant-scoped-access-rule.spec.ts`: refuses a repository, an entity manager read and write, a query builder, a join, an instance, an alias, injection, feature registration, names, raw SQL and the query runner; allows the sanctioned uses. Routes found around it before merge are closed in the last section |
| The rule's list matches the schema                             | `tenant-scoping-tables.spec.ts`: covers every table that carries an organization column                                                                                                                                                                                                                           |
| Scoping holds on the real tables (ORG-006)                     | `tenant-scoping-tables.spec.ts`, for each of the seven tables: only the caller's rows for an unfiltered query; scope kept through count and builder; `where()`/`orWhere()` refused; no update or insert into another tenant                                                                                       |
| The last administrator, under concurrency (ORG-011)            | `organizations.spec.ts`: cannot be demoted, removed or leave; survives two administrators demoting each other at once; kept by the database when the use-case is bypassed, under concurrency                                                                                                                      |
| `LAST_ADMINISTRATOR` over HTTP                                 | `organizations.e2e-spec.ts`: answers LAST_ADMINISTRATOR when the last administrator would be removed or demoted                                                                                                                                                                                                   |
| The prompt's journey                                           | `organizations.e2e-spec.ts`: creates an organization, invites, accepts, assigns a role and removes the member                                                                                                                                                                                                     |
| Removal ends access at once and keeps history (ORG-012)        | `organizations.spec.ts`: ends a removed member's access at once, keeps their history, and publishes it for their leads                                                                                                                                                                                            |
| Cross-organization denial on every identifier route (NFR-026)  | `organization-authorization.e2e-spec.ts`: a case for every identifier-bearing route of this phase, taken from the OpenAPI document; each refused; the victim left exactly as it was                                                                                                                               |
| Every organization action against every caller                 | `organization.policies.spec.ts`: the full matrix, a member leaving and keeping their own licence, impersonation refused, inert staff roles                                                                                                                                                                        |

## Slice 2: verification, evidence handling, licensing checks, queues and claims

**Command:** `pnpm verify`. **Where:** as slice 1, on `e292fb0` plus this slice. **Result:**
exit 0. CI on pull request #14 had passed slice 1 on a clean checkout (format, lint and
types; tests; API contract; security).

| Suite       | Files | Tests | Duration |
| ----------- | ----- | ----- | -------- |
| unit        | 26    | 774   | 1.5s     |
| integration | 18    | 300   | 69.9s    |
| end-to-end  | 11    | 103   | 31.9s    |

New or grown in this slice:

```
unit         src/modules/verification/domain/verification-domain.spec.ts              56
unit         src/modules/authorization/domain/policies/verification.policies.spec.ts  64
integration  test/integration/verification.spec.ts                                    18
integration  test/integration/tenant-scoping-tables.spec.ts                    30 -> 50
e2e          test/e2e/verification.e2e-spec.ts                                         2
e2e          test/e2e/organization-authorization.e2e-spec.ts                   16 -> 26
```

The migration `1796250000000-VerificationAndEvidence` was applied to a fresh database, to
the seeded development database, reverted and applied again; the seed ran cleanly after it.

| Evidence                                                                | Test                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every transition and every refusal of the case lifecycle (TRU-003)      | `verification-domain.spec.ts` (verification lifecycle); `verification.spec.ts`: every transition recorded with actor and reason                                                                                              |
| Only a person decides (TRU-007)                                         | `verification.spec.ts`: refused by the database for anyone not holding the verification officer role, and an approval without a decision; `verification.policies.spec.ts`                                                    |
| One open case per subject and type, under a race (TRU-006)              | `verification.spec.ts`: never two open cases of one type for one subject, even at once                                                                                                                                       |
| Evidence accepted by content, stripped, quarantined (TRU-011, TRU-012)  | `verification-domain.spec.ts` (evidence content); `verification.spec.ts`: removes metadata before storing; judges by content and stores nothing refused; destroys infected content and keeps unscannable content quarantined |
| Evidence access writes an access log row every time (TRU-010)           | `verification.spec.ts`: writes an access log row for every link issued, to the officer holding the case only; altered, expired and unissued links answer 404                                                                 |
| Retention deletion by a job whose runs are recorded (TRU-013)           | `verification.spec.ts`: deleted when its retention ends, by a job whose run is recorded with counts                                                                                                                          |
| Approvals expire on their own and re-open (TRU-004)                     | `verification.spec.ts`: stops counting at the end of its validity at once, then expired, re-opened and announced; `verification.e2e-spec.ts`: lets it expire                                                                 |
| A check that cannot complete leaves it unverified (TRU-020)             | `verification.spec.ts`: an unanswered register lookup leaves the licence unverified; unscannable evidence stays quarantined                                                                                                  |
| The summary other modules see (TRU-015)                                 | `verification-domain.spec.ts`: carries level, status, validity and a reference, and nothing else                                                                                                                             |
| Claims: exactly one of two at once; lapse; release (ADM-006 to ADM-011) | `verification.spec.ts` (the queue and its claims), `verification-domain.spec.ts` (work claims)                                                                                                                               |
| The prompt's journey                                                    | `verification.e2e-spec.ts`: submits a case with evidence, reviews it, approves it, and lets it expire                                                                                                                        |
| A moderator attempting to read verification evidence is refused         | `verification.e2e-spec.ts`: refuses a moderator every way to verification evidence                                                                                                                                           |
| Cross-organization denial on the new identifier routes                  | `organization-authorization.e2e-spec.ts`: every verification route; and the case list for another organization                                                                                                               |
| Scoping on the new organization-owned tables (ORG-006)                  | `tenant-scoping-tables.spec.ts`: the five verification tables, each proven as the others                                                                                                                                     |

## Slice 3: mandates, commercial terms, properties' identity, and eligibility (INV-D2, INV-D3)

**Command:** `pnpm verify`. **Where:** as slice 1, on `d8bcb4c` plus this slice. **Result:**
exit 0.

| Suite       | Files | Tests | Duration |
| ----------- | ----- | ----- | -------- |
| unit        | 28    | 841   | 1.4s     |
| integration | 19    | 338   | 84.4s    |
| end-to-end  | 12    | 113   | 35.4s    |

New or grown in this slice:

```
unit         src/modules/mandates/domain/mandates.spec.ts                             11
unit         src/modules/authorization/domain/policies/authority.policies.spec.ts     56
integration  test/integration/mandates.spec.ts                                        18
integration  test/integration/tenant-scoping-tables.spec.ts                    50 -> 70
e2e          test/e2e/mandates.e2e-spec.ts                                             1
e2e          test/e2e/organization-authorization.e2e-spec.ts                   26 -> 35
```

The migration `1796260000000-PropertiesMandatesAndTerms` was applied to a fresh database, to
the seeded development database, reverted and applied again. `properties` carries identity
and ownership only: `id`, `organization_id`, `created_by`, `created_at`.

A concurrency defect found and fixed in this slice: two exclusive offers for one property
racing could meet inside the exclusion constraint's check, where each waits on the other's
uncommitted row, and one was aborted as a deadlock (`40P01`) rather than refused as a
conflict. The constraint held throughout (only one offer ever committed); the fix takes the
properties' row locks in id order before reading coverage, so the second offer queues, then
sees the first and is refused by name. The race test passed three runs in a row after it,
and a further test proves the constraint refuses the overlap on its own with the use-case
bypassed.

### INV-D2: mandate revocation withdraws dependent listings within the stated period

**Phase 2 half, green.** **Listing half, phase 3: not verified here.**

| Evidence                                                                | Test                                                                                                                                                                           |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Authority and eligibility gone at once on revocation (ORG-017)          | `mandates.spec.ts`: removes authority at once, for publishing and viewing assignment, before anything is delivered                                                             |
| The event written in the revoking transaction, with what depended on it | `mandates.spec.ts`: the `mandate.revoked` row is committed with the revocation, naming the property, intent, both organizations and the reason; none when the revocation fails |
| Delivered by the relay, and the organization told with the reason       | `mandates.spec.ts`: delivered on the next drain; a `mandate_revoked` notice with the reason and the coverage                                                                   |
| Expiry: authority gone at the period's end, before any sweep            | `mandates.spec.ts`: removes authority at the end of the period                                                                                                                 |
| Expiry detected by a recorded sweep within its interval                 | `mandates.spec.ts`: the `mandate-expiry` run is recorded in `job_runs`, started within `MANDATE_EXPIRY_INTERVAL_MS` of the end, and announces it to both organizations         |
| Over HTTP                                                               | `mandates.e2e-spec.ts`: grants, is eligible to publish, revokes, is ineligible at once, and delivers the withdrawal event as a notice                                          |

The test that must close the listing half, in phase 3: the integration test the phase 3
prompt lists as "loss of each condition after publication withdraws the listing", run for a
mandate revoked, a mandate expired, and a licence verification ended, consuming
`mandate.revoked`, `mandate.expired` and `verification.approval_ended`, and asserting the
reason recorded on the listing within the stated period.

### INV-D3: licence expiry blocks publication and viewing assignment

**Green as phase 2 states it.** Withdrawing already published listings on licence expiry, the
further clause in `invariants.md`, is phase 3's consumer of `verification.approval_ended`.

| Evidence                                                        | Test                                                                                                                                         |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Licence verification lapses: both blocked at once               | `mandates.spec.ts`: blocks publication and viewing assignment at once when the licence verification lapses; the sweep tells the organization |
| Licence details change: its approval ends, both blocked at once | `mandates.spec.ts`: blocks them at once when the licence's details change                                                                    |
| The organization leaves active: both blocked at once (ORG-004)  | `mandates.spec.ts`: blocks them at once when the organization leaves active                                                                  |
| Verification expiry propagates to publishing eligibility        | `mandates.spec.ts`: propagates the organization's verification expiry to publishing eligibility                                              |
| An owner needs no licence for its own property                  | `mandates.spec.ts`: needs no licence for an owner acting on its own property                                                                 |

| Other evidence                                                   | Test                                                                                                                                          |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Mandate validity as a pure function of dates, status and intent  | `mand/domain/mandates.spec.ts` (mandate validity)                                                                                             |
| Exclusivity conflict detection (ORG-020)                         | `mand/domain/mandates.spec.ts` (exclusivity); `mandates.spec.ts` (refused and named; two offers racing; the database itself)                  |
| Immutable versions, readable after revocation (ORG-021, ORG-023) | `mandates.spec.ts` (versions)                                                                                                                 |
| Commercial terms as versions, in force by instant                | `mandates.spec.ts` (commercial terms)                                                                                                         |
| Scoping on the new tables, including two-party rows              | `tenant-scoping-tables.spec.ts`: `properties`, `commercial_terms`, `mandates`, `mandate_versions`, `mandate_coverages`                        |
| Cross-organization denial on the new routes                      | `organization-authorization.e2e-spec.ts`: every mandate route, eligibility, commercial terms, the mandate list and granting in another's name |

## Slice 4: moderation, trust signals, and INV-D7

**Command:** `pnpm verify`. **Where:** as slice 1, on `471c40e` (slice 3 and the secret-scan
allowlist) plus this slice. **Result:** exit 0.

| Suite       | Files | Tests | Duration |
| ----------- | ----- | ----- | -------- |
| unit        | 30    | 912   | 1.43s    |
| integration | 20    | 380   | 107.10s  |
| end-to-end  | 14    | 127   | 41.58s   |

New or grown in this slice:

```
unit         src/modules/moderation/domain/moderation.spec.ts                          4
unit         src/modules/authorization/domain/policies/moderation.policies.spec.ts    67
integration  test/integration/moderation.spec.ts                                      22
integration  test/integration/tenant-scoping-tables.spec.ts                    70 -> 90
integration  test/integration/verification.spec.ts            18 (one test extended)
e2e          test/e2e/moderation.e2e-spec.ts                                           1
e2e          test/e2e/evidence-exposure.e2e-spec.ts                                    5
e2e          test/e2e/organization-authorization.e2e-spec.ts                   35 -> 43
```

The migration `1796270000000-Moderation` was applied to a fresh database, then to the
development database populated with an active organization and a notice of every kind that
existed before it; reverted with a notice of a new kind present (the narrower check is put
back `NOT VALID`, since notices are append-only); and applied again, its check validating
every row. The seed ran cleanly after it.

Two defects found in this slice:

- **A leak, found by the INV-D7 sweep while it was being written.** The
  `verification.evidence_received` event carried the evidence id onto the event bus, which
  search, partner feeds and analytics will read. It now names the case, and the scan handler
  scans what the case holds in quarantine; one file the scanner cannot take no longer holds
  up the others. `verification.spec.ts` now asserts both.
- **A flaky test, found by the first `pnpm verify` of this slice.** A take-down and its
  restoration decided at the same fixed-clock instant were ordered by their random ids. The
  test now decides the appeal a minute later, as it would happen; the suite then passed three
  runs in a row and the run above is the second full `pnpm verify`.

### INV-D7: identity evidence and title documents never reach a public, partner, index or moderator surface

**Green.** The world holds all three kinds of evidence phase 2 stores (a registration
certificate behind an approved organization, a member's identity document carrying location
and opened by an officer through a logged link, a title deed behind an approved property
authority) and a moderation history about the same organization. Nothing that would show
evidence had leaked may appear anywhere: the files' content, ids, storage keys, digests,
grant ids, link signatures, or the field names and kinds only an evidence record carries.

| Evidence                                                              | Test                                                                                                                                                                                             |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Every public read, with every identifier filled in from the world     | `evidence-exposure.e2e-spec.ts`: reaches no public read                                                                                                                                          |
| Every moderator read; every verification route refuses a moderator    | `evidence-exposure.e2e-spec.ts`: reaches no moderator read, and every verification route refuses a moderator; `verification.e2e-spec.ts`: refuses a moderator every way to verification evidence |
| The event bus that search, partner feeds and analytics will be fed    | `evidence-exposure.e2e-spec.ts`: reaches no event a search index, partner feed or analytics consumer would be fed; `verification.spec.ts`: the events name the case, never a file                |
| No operation but the applicant's and officer's own describes evidence | `evidence-exposure.e2e-spec.ts`: is described by no schema except the applicant's and officer's own routes                                                                                       |
| What other modules can import from verification, pinned               | `evidence-exposure.e2e-spec.ts`: offers other modules nothing that reads evidence                                                                                                                |
| Every verification and moderation action against every caller         | `verification.policies.spec.ts`, `moderation.policies.spec.ts` (a moderator, and a partner, refused everything on verification)                                                                  |

Partner feeds (phase 8), the search index and analytics do not exist yet. Each can only be
fed from the outbox and from other modules' public surfaces, both held by the sweep above;
each must repeat the sweep against its own surface when it is built.

| Other evidence                                                              | Test                                                                                                                                                                                         |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reports collect on one flag, one per person, even at once (TRU-026)         | `moderation.spec.ts`: collects reports of one item on one flag, at its worst reason, one per person; makes one flag of two first reports at once                                             |
| Only what is published can be reported                                      | `moderation.spec.ts`: refuses a report of what is not published: a draft, an unknown kind, or what is down                                                                                   |
| Severity orders the queue (TRU-027, ADM-006)                                | `mod/domain/moderation.spec.ts`; `moderation.spec.ts`: offers the most severe first, then the oldest, without what another moderator holds; pages the queue in order                         |
| Claims on the moderation queue (ADM-007 to ADM-011)                         | `moderation.spec.ts`: exactly one of two moderators claiming at once; a lapsed or released claim returns; only the claimant decides; all audited                                             |
| Taken down at once, event in the same transaction, owner told why (TRU-029) | `moderation.spec.ts`: takes content down at once, writes its event in the same transaction, and tells the organization why; `moderation.e2e-spec.ts`                                         |
| The owner sees take-downs and reasons, never the reporter                   | `moderation.spec.ts`: shows the organization its take-downs and why, never who reported, and not its dismissals                                                                              |
| One appeal, decided by someone else (TRU-030)                               | `moderation.spec.ts`: one appeal per take-down; even when two appeal at once; never decided by the moderator who made the decision, by the use-case or by the database; decided once at once |
| Overturned restores at once, upheld stays down, owner told (TRU-031)        | `moderation.spec.ts`: restores the content at once when the appeal is overturned; leaves it down when upheld                                                                                 |
| Append-only record (TRU-032)                                                | `moderation.spec.ts`: keeps reports and decisions append-only, and nothing deleted                                                                                                           |
| Trust signals, computed when asked (TRU-022 to TRU-025)                     | `moderation.spec.ts`: shows a current verification as a trust signal and nothing else; drops it the moment it lapses, before any sweep; no public profile unless active                      |
| The public profile is the one new public route                              | `identity-authorization.e2e-spec.ts`: opens exactly the allowlisted operations to a caller with no session                                                                                   |
| Scoping on the five new tables (ORG-006)                                    | `tenant-scoping-tables.spec.ts`: `content_flags`, `content_reports`, `moderation_decisions`, `content_takedowns`, `moderation_appeals`                                                       |
| Cross-organization denial on the new routes                                 | `organization-authorization.e2e-spec.ts`: every moderation route, the decisions list and the public profile                                                                                  |

Not closed here: TRU-029's public search and partner feeds, which do not exist (they must
filter by `ModerationQueries.takenDownAmong` and react to `moderation.content_taken_down` and
`moderation.appeal_decided`); TRU-033's listings, media and reviews, which arrive in later
phases.

## Review before merge: routes around the lint rule, closed (ORG-006, ADR-0008)

Before merging, the coordinating session probed `pmtp/tenant-scoped-access` through the
repository's real ESLint configuration, with a direct `getRepository(OrganizationEntity)`
as the control. The control was refused. Five other routes passed `pnpm lint` with no
error from any rule:

| Route                                                                     | Before | Now                                                                                         |
| ------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------- |
| `import { OrganizationEntity as Org }`, then `getRepository(Org)`         | passed | refused (`renamed`)                                                                         |
| `import * as entities`, then `getRepository(entities.OrganizationEntity)` | passed | refused (`renamed`)                                                                         |
| `// eslint-disable-next-line pmtp/tenant-scoped-access`                   | passed | refused by test: no directive in application code may name the rule, or name no rule        |
| `/* eslint-disable pmtp/tenant-scoped-access */` at the top of a file     | passed | refused by the same test                                                                    |
| A literal SQL string held in a variable, then `.query(sql)`               | passed | unchanged: raw SQL is the residue ADR-0008 accepts until row-level security, before phase 8 |

Reading the rule found more. Each is now refused, and proven in
`test/unit/tenant-scoped-access-rule.spec.ts`:

- An entity read back out of a registry (`ORGANIZATIONS_ENTITIES[0]`,
  `ENTITIES.find(...)`), or a registry renamed. A registry may now only be spread into an
  entity list, passed as the data source's `entities`, or re-exported under its own name.
- A second entity class mapping an organization-owned table, by
  `@Entity('organization_memberships')` or by TypeORM's default naming
  (`@Entity() class OrganizationMemberships`), and a `@ViewEntity` or `@JoinTable` over
  one. Slice 1's spec allowed `@Entity({ name: "branches" }) class BranchRow {}` as "the
  table's own declaration". That case was one of the routes: it now sits among the
  refusals, and the listed entity declaring its table is the allowed case.
- An entity's name, or its Nest repository token, as a string inside a decorator
  (`@InjectRepository('OrganizationEntity')`, `@Inject('BranchEntityRepository')`).
  Decorator strings had been exempt.
- A renaming destructure (`const { AgentProfileEntity: A } = await import(...)`), and a
  read off a dynamically imported module.

Two repository-wide tests make "with no exceptions" mechanical rather than a convention:

- No comment in application code is a directive that names the rule, or names no rule.
- The repository's own configuration applies the rule, as an error, to every application
  file: everything under `apps/api/src` except migrations and `*.spec.ts`.

Both were mutation-tested. A directive planted in an organizations file, and a config
block switching the rule off for `modules/organizations`, each failed its test, naming the
file. Removing them passed.

What a lint rule still cannot see, and ADR-0008 accepts until row-level security: SQL and
names assembled at runtime from parts, and reflection over the data source's runtime
metadata.

Recorded run, on the fix: `pnpm format:check` 0, `pnpm lint` 0, `pnpm typecheck` 0,
`pnpm test:unit` 949 passed. Integration and e2e are unchanged by it and run in CI.
