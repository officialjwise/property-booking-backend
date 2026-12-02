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

| Evidence                                                       | Test                                                                                                                                                                                                                                          |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The lint rule makes the bypass unreachable (ORG-006, ADR-0008) | `tenant-scoped-access-rule.spec.ts`: refuses a repository, an entity manager read and write, a query builder, a join, an instance, an alias, injection, feature registration, names, raw SQL and the query runner; allows the sanctioned uses |
| The rule's list matches the schema                             | `tenant-scoping-tables.spec.ts`: covers every table that carries an organization column                                                                                                                                                       |
| Scoping holds on the real tables (ORG-006)                     | `tenant-scoping-tables.spec.ts`, for each of the seven tables: only the caller's rows for an unfiltered query; scope kept through count and builder; `where()`/`orWhere()` refused; no update or insert into another tenant                   |
| The last administrator, under concurrency (ORG-011)            | `organizations.spec.ts`: cannot be demoted, removed or leave; survives two administrators demoting each other at once; kept by the database when the use-case is bypassed, under concurrency                                                  |
| `LAST_ADMINISTRATOR` over HTTP                                 | `organizations.e2e-spec.ts`: answers LAST_ADMINISTRATOR when the last administrator would be removed or demoted                                                                                                                               |
| The prompt's journey                                           | `organizations.e2e-spec.ts`: creates an organization, invites, accepts, assigns a role and removes the member                                                                                                                                 |
| Removal ends access at once and keeps history (ORG-012)        | `organizations.spec.ts`: ends a removed member's access at once, keeps their history, and publishes it for their leads                                                                                                                        |
| Cross-organization denial on every identifier route (NFR-026)  | `organization-authorization.e2e-spec.ts`: a case for every identifier-bearing route of this phase, taken from the OpenAPI document; each refused; the victim left exactly as it was                                                           |
| Every organization action against every caller                 | `organization.policies.spec.ts`: the full matrix, a member leaving and keeping their own licence, impersonation refused, inert staff roles                                                                                                    |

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
