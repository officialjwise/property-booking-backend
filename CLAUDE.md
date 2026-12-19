# CLAUDE.md

Instructions for Claude Code working in this repository. Read this first, every session.

## What this is

Backend for a property marketplace that does four jobs on one catalogue: property
discovery for sale and long-term rent, short-stay accommodation reserved as dated inventory,
consented live tracking for physical viewings, and governed distribution to agencies and
partners.

Backend only. No frontend lives here. A separate frontend engineer consumes this API, so
the contract is a product, not an afterthought.

The requirement baseline is `SRS-PMTP-001`. Requirement IDs look like `BOOK-017`,
`TRK-021`, `INV-A3`. Cite them in commits, tests and PRs.

## The five invariants

These are the whole reason this codebase is careful. Everything else is negotiable; these
are not. Full statements in `docs/architecture/invariants.md`.

| ID    | Invariant                                                                             |
| ----- | ------------------------------------------------------------------------------------- |
| INV-A | Inventory is never double-sold. Enforced by database constraints, never app checks.   |
| INV-B | Money is server-computed, provider-verified, and recorded in an immutable ledger.     |
| INV-C | Location sharing is consented, task-bounded, revocable, and stops dead on terminate.  |
| INV-D | A visible listing always has live authority behind it: ownership or a valid mandate.  |
| INV-E | No partner reads outside its scope, and no integration is claimed without a contract. |

A feature touching any of these is not done until its evidence tests pass. Code review is
not evidence.

## Commands

```bash
pnpm bootstrap          # install, build contracts, create .env from the example
pnpm db:up          # start Postgres and Redis in Docker
pnpm db:migrate     # apply migrations
pnpm db:seed        # synthetic accounts and a small world, built through the API
pnpm dev            # run the API with reload

pnpm verify         # format, lint, typecheck, build, all tests. Run before every commit.

pnpm test:unit         # fast, no I/O
pnpm test:integration  # real Postgres, real Redis; in parallel, one database per worker
pnpm test:e2e          # full HTTP through a booted app
pnpm test:realtime     # two processes of the built app sharing Postgres and Redis
pnpm test:smoke        # shallow checks against a running deployment
pnpm test:performance  # latency at 250,000 listings; CI's own job, not in verify

pnpm docs:api       # regenerate OpenAPI and the Postman collection
```

If `pnpm verify` does not pass, the work is not finished. Do not report it as finished.

## How to work here

**Vertical slices, not layers.** A slice ships a migration, contracts, domain logic, an
endpoint, authorization, tests and docs together. Never a week of entities followed by a
week of controllers.

**Phase prompts drive the build.** `docs/prompts/` holds one prompt per phase. Work the
current phase to completion, prove it, then move on. Do not start a later phase while an
earlier invariant lacks evidence.

**Definition of done** for any slice:

1. Migration written by hand, applied to a fresh database and to a populated one.
2. Types added to `packages/contracts` and exported, because the frontend needs them.
3. Authorization enforced in the use-case, not only on the route.
4. Unit, integration and e2e tests passing, covering every state transition.
5. Invariant evidence recorded where `INV-*` applies.
6. OpenAPI regenerated, Postman regenerated.
7. `docs/requirements/traceability-matrix.md` updated in the same commit.
8. `pnpm verify` green.

## Architecture rules

- **Modular monolith.** One deployable, hard module boundaries. A module is reachable only
  through `src/modules/<name>/public.ts`. ESLint enforces this; do not add exceptions.
- **Layering inside a module:** `api/` (controllers, DTOs) depends on `application/`
  (use-cases) depends on `domain/` (entities, rules). `infrastructure/` implements ports
  defined in `domain/`. Dependencies point inward, never outward.
- **Controllers are thin.** Parse, delegate to one use-case, serialise. No business logic,
  no repository access, no conditionals about domain state.
- **No God services.** A use-case class does one thing and is named for it:
  `CreateBookingHoldUseCase`, not `BookingService.doEverything`.
- **Providers sit behind ports.** No provider SDK type ever appears in `domain/` or
  `application/`. Every port has a deterministic fake used by tests.
- **Redis is never a source of truth** for money or inventory. Cache, queues, rate limits
  only.

## Non-negotiable coding rules

- **Money** is an integer in minor units plus an ISO 4217 code. Never a float, never a
  bare number. Use the `Money` helpers in `@officialjwise/property-booking-contracts`
  (imported throughout as `@contracts`).
- **Time** is UTC in the database. A stay date, an availability date and a cancellation
  deadline are _local calendar dates in the property's IANA zone_, not instants. Never use
  the server's local zone for anything.
- **Validation** at the edge with DTOs, unknown fields rejected. **Serialisation** through
  an explicit allowlist, never by returning an entity.
- **Errors** use the typed envelope with a stable machine-readable code. Never leak a
  stack trace, a SQL string or an internal id.
- **Every mutation that creates money or inventory effects requires `Idempotency-Key`.**
- **Never log** a credential, token, OTP, full payment payload, verification document or
  precise coordinate. The redaction layer is not optional.
- **Never commit a secret.** `.env.example` holds placeholders only.
  A placeholder containing digits reads as a real key to the secret scanner, so write
  them in the shape the existing ones use: `replace-me-with-a-48-byte-random-string`.
- `any` is a lint error. So is a floating promise. Fix them, do not suppress them. A
  suppression comment needs a stated reason on the line above.

## Database rules

- Migrations are **hand-written SQL inside the migration class**. Never trust a generated
  migration without reading every line.
- Forward-only. A migration that has shipped is never edited; write another.
- Every foreign key has an index. Every unique business rule has a unique constraint.
- Correctness that matters lives in the database: exclusion constraints for date ranges,
  check constraints for capacity and money, unique constraints for idempotency.
- Nothing that has carried a transaction is hard-deleted. Archive and anonymise.
- Coordinates are canonical `numeric` latitude and longitude. PostGIS geography and its
  GIST index are created when the extension exists. See `docs/architecture/adr/ADR-0005`.

## API rules

Full standard in `docs/engineering/rest-api-standards.md`. The short version:

- Base path `/api/v1`. Plural nouns, no verbs in paths.
- `POST` creates and returns `201` with the resource. `PATCH` partially updates. `DELETE`
  returns `204`. Never `200 {"success": false}`.
- Cursor pagination on every collection, capped page size, no unbounded list.
- Every response carries `X-Correlation-Id`. Every error carries the same id in its body.
- Status codes mean what they mean: `401` not authenticated, `403` authenticated and
  refused, `404` when revealing existence would leak, `409` conflict, `422` validation.

## Git and releases

- Branches: `feat/<area>-<short>`, `fix/…`, `chore/…`. Never commit to `main`.
- Conventional Commits. The scope is the module. Reference requirement IDs in the body.
- Squash merge to `main`. `main` is always releasable.

### Merging

You open the pull request and you merge it. Never commit to `main` directly.

**Never merge before the checks are green.** This repository cannot enforce that, because
branch protection and rulesets both require a paid plan on a private repository, so
nothing stops a red merge but this rule. Wait:

```bash
gh pr checks <number> --watch
node scripts/merge-pr.mjs <number> [--body-file <path>]
```

The script merges only when every check has passed and GitHub calls the pull request
`MERGEABLE`, and only the head commit those checks ran on. Every job in
`.github/workflows/ci.yml` must have reported a check by name, Tests included: with no
branch protection there are no required checks, so nothing else waits for a job whose
check has not registered yet. Use the script, never GitHub's auto-merge. **It never deletes a branch
itself:** `gh pr merge --squash --delete-branch` does, and only after GitHub has merged.
Never chain a `git push --delete` after a merge command. On 2026-12-17 one ran after
GitHub refused a merge as `CONFLICTING`, because the merge was piped through `tail` and
its failure lost, and it closed #70.

A passing local `pnpm verify` is not a substitute and does not license an early merge. It
runs on one machine, with one `.env` that may hold values the committed example does not,
against a database that is already migrated. CI runs on a clean checkout, which is the
only place a missing environment variable, an unapplied migration or an uncommitted file
shows up.

**Stop and ask before merging, even when green:**

- a migration, because it is forward-only and cannot be edited once it has shipped
- anything that changes the published contract, because the frontend engineer builds
  against it and a break there costs them a day
- a change to an ADR's status, or to any `INV-*` evidence row

### Working unattended

Most sessions here run with nobody watching. When no one is available to answer, the
"stop and ask" cases above are suspended: record and proceed instead. Say in the pull
request body that it carries a migration, a contract change, or an ADR status change, so
it can be found later, then merge it once green.

What does not change when nobody is watching:

- **Never merge red.** If the checks fail and you cannot fix the cause, leave the pull
  request open, write what failed and what you tried in a comment, and stop. Do not merge
  with a note promising a follow-up.
- **Push a tag only when the product owner asks for a release by version** (the product
  owner, 2026-12-18). A tag publishes an immutable version to GitHub Packages and attaches
  assets to a release, and neither can be withdrawn: `v0.1.0` shipped a package
  containing no types and is still installable. What protects against that was never who
  typed the command, because the artifact does not exist until the tag is pushed. It is
  the check afterwards, below, and it is not optional. Never tag unasked, never tag to
  tidy up, and never tag because work looks finished.
- **Never weaken a test, a constraint, or an invariant's evidence to make a phase pass.**
  Not by loosening an assertion, not by deleting a case, not by marking a row `verified`
  on the strength of a test that no longer proves it. A phase left unfinished with an
  honest account of where it stopped is worth more than a green one that proved nothing,
  because the next session can act on the first and is misled by the second.
- **Leave `main` releasable.** If you stop part way, stop somewhere `pnpm verify` passes.

Stop and write a report rather than decide, even though nobody is waiting, when:

- an invariant's evidence cannot be made to pass, and the reason might be that the
  invariant is right and the design is wrong
- a requirement contradicts another requirement, or contradicts an accepted ADR
- the decision is irreversible and could reasonably go either way
- the work needs a credential, an account, or a provider that is not configured; never
  invent one, and never claim an integration that is not authorised

Write that report into the phase's evidence file and say so in the pull request, where it
will be read. A comment in a session transcript is lost.

**Green is necessary, not sufficient.** CI has passed on a release tarball containing no
types at all, on a test harness that could not start without a complete `.env`, and on a
version hardcoded in two places so that `/health/info` misreported what was deployed.
Each was found by inspecting the published artifact, not the status badge.

**After every tag, check the artifact.** Wait for the release workflow, download the
published assets, and report as numbers, never as an assurance:

- the contracts tarball's size in bytes, and that it is tens of kilobytes rather than one;
- that it carries `dist/index.d.ts`, and how many `.d.ts` files it carries;
- that no `.tsbuildinfo` leaked into it;
- the version in the tarball's `package.json`;
- the version `openapi.json` reports, with its count of paths and of schemas;
- that each field the release is specifically about is present in the published types.

If any of those is wrong, say so plainly and do not call the release done. A tag cannot be
withdrawn, so the only honest answer to a bad artifact is to say what is wrong in it and
cut another version. The release note in `docs/releases/` goes on the release page, as the
file says: the workflow does not read it.

- **v0.9.0 is retired.** It was tagged at `ec6250a` and never published: the release run was
  cancelled in Verify at the job's 30-minute limit, so nothing was packed or published.
  Its changes shipped in v0.10.0. Never reuse the number, and never read the gap as a
  withdrawal.
- **The release job does not run the suite; it checks CI passed on the tagged commit**
  (`scripts/release-gate.mjs`, 2026-12-19). It fails closed on a missing, unfinished or
  failed check, and never waits. Tag only a commit whose CI run, as a push or a manual
  run, finished green. `main`'s run is cancelled when the next merge lands first; re-run
  it before tagging that commit. `docs/engineering/git-and-release-workflow.md` covers
  each refusal.
- Tags are `v<major>.<minor>.<patch>`. Pushing a tag runs the release workflow, which
  publishes `@officialjwise/property-booking-contracts` to GitHub Packages and attaches
  `openapi.json`, the Postman collection and the contracts tarball to the GitHub release.
  **This is how the frontend engineer gets types.** Breaking the API contract without a
  version bump and release notes breaks them.

## What to skip

Speed matters, so do not spend time on: abstractions with one implementation and no second
planned, an ADR for a reversible choice, interfaces over DTOs, barrel files for internal
folders, test coverage percentage targets, commenting what the code already says, or
refactoring a module you were not asked to touch.

Do not skip: the invariant evidence, the migration review, the authorization tests, the
contracts package, or `pnpm verify`.

## Current state

**Phase 0 complete.** Workspace, config, logging, errors, correlation, health, Swagger,
database layer, audit, outbox, idempotency, the test harness and CI.

**Phase 1 complete.** Accounts, sessions, access control, credentials, two-step
verification over TOTP, staff actions, consent, and account closure with an erasure
notice delivered through the outbox. Released as `v0.2.0`.

ADR-0008 is Accepted, so organization scoping is settled. ORG-006 stays `in-progress`
until the ESLint rule in Phase 2 closes the bypass the ADR accepted on that condition,
and until the scoping proof runs against real organization-owned tables rather than a
fixture. ACC-010 is deferred, out of scope.

Known gaps carried forward, recorded in the architecture doc: no staff path to reset
two-step verification, so losing both an authenticator and the recovery codes means
lockout; no data export endpoint; no scheduled purge for old sign-in attempts or for the
address left on a dead closure notice; the authenticator-secret encryption key cannot be
rotated.

`SRS-PMTP-001` is in `docs/specs/`. The PDF is authoritative; the markdown beside it was
extracted from it and is lossy, so check the PDF before relying on a statement. The
baseline is 1.2: the PDF plus CR-001 and CR-002. **CR-002 (2026-12-16) withdraws SMS
entirely:** MSG-012 and ACC-005 are withdrawn, MSG-029 restates the channels as in-app,
email and push, and email, through a provider adapter, carries everything SMS would have.
Never build an SMS sender. **Push is not withdrawn** (the product owner, 2026-12-18). CR-002
removed SMS because it costs money per message and needs a provider; push is neither. It
is not built because no mobile app exists to receive it: that is "not built", never
"withdrawn", so do not reopen it. **Marketing by SMS is retired** with it: nobody is asked,
the API refuses it, and the database refuses a new grant (`consent_records_sms_retired`),
while a grant from before stays as history and closure still ends it. **The `phone` field
stays:** it is a contact detail, and the leads module's contact detection is built around
phone numbers. On
2026-12-14 every matrix row was set against its real statement, and none carries
reconstructed text any more. A row is `verified` only if its tests prove every clause.
The record, with every finding:
`docs/requirements/evidence/srs-pmtp-001-reconciliation.md`.

The phase notes below, and many test titles, name IDs as the reconstruction understood
them. LEAD-001, for one, which phase 6 closed on its short-stay refusal, also asks for a
preferred contact method and viewing times, and is `in-progress`. Where a note and the
matrix disagree, the matrix is current.

**The refresh token is a cookie, never a field** (2026-12-18, the product owner): HttpOnly,
Secure, SameSite=Strict, host-only, `Path=/api/v1/auth`, named `pmtp_refresh`. Sign-in, the
second factor and `POST /auth/tokens` set it; the refresh reads it and takes no body;
sign-out clears it. Never put the token back in a body, and never widen the cookie to
`Domain=.bytebeaconenterprise.com` or `SameSite=None`: `refresh-cookie.ts` says why.
Pages on another site (`*.vercel.app`, `localhost` calling staging) cannot refresh.
The three routes that set or read it carry `RefuseCrossSiteGuard` (ACC-024): a browser
request whose `Origin` is not trusted is refused `403` before the cookie is read. A new
route that sets or reads the cookie carries it too; `refresh-cookie-surface.spec.ts` fails
otherwise.

**Phase 2 complete.** Organizations, memberships, mandates, verification and evidence,
licensing, moderation. The tenant-scoping lint rule and the scoping proof over real
organization-owned tables are in place.

**Phase 3 complete.** Properties, units, listings, the publish gate, media and address
privacy. Evidence: `docs/requirements/evidence/phase-03-catalogue.md`.

**Phase 4 complete.** Public search, the map, ranking, paid placement and the search
index, on PostgreSQL full text and PostGIS with a checked fallback. Evidence, including the
measured latency at 250,000 listings: `docs/requirements/evidence/phase-04-search.md`.
SEA-005 waited on phase 6's dated inventory, and is `verified` since 2026-12-17; SEA-011 and
SEA-030 to SEA-033 (P1) are not built. INV-D4 stays `in-progress` until partner feeds and bookings exist.

**Phase 5 complete.** Enquiries, leads, conversations, offers, contact disclosure,
viewings, and consented live tracking over server-sent events (ADR-0009). All ten INV-C
items are proven, on one node and on two. Evidence:
`docs/requirements/evidence/phase-05-leads-viewings-tracking.md`.

- **The offer-acceptance wording is a marked placeholder.** It must not reach a real
  user unreviewed, and production refuses it at boot. Counsel's wording goes in as a new
  notice version, with no code change.
- **`FEATURE_LIVE_TRACKING` is on in development and tests only.** Production refuses
  it until the impact assessment is signed off.
- **Left open:**
  - LEAD-001's short-stay refusal waits on phase 6;
  - PROP-037's booking ground is phase 6;
  - DAT-002 still lacks purges for sign-in attempts and closure-notice addresses.

**Phase 6 complete.** Rate plans, taxes, cancellation policies, the dated calendar,
quotes, holds, bookings, sandbox payments, cancellation and amendment. All seven INV-A
items are proven by concurrent transactions on PostgreSQL, and shown to fail with the
database guards dropped. INV-B1 and INV-B5 are proven against the sandbox. LEAD-001 and
PROP-037 are closed. Evidence: `docs/requirements/evidence/phase-06-rates-availability-booking.md`.

- **The single-unit exclusion constraints carry `exclusive AND`**, set by trigger from
  the unit's capacity, so a pool can take overlapping bookings. ADR-0002's decision is
  unchanged; the evidence file records the predicate.
- **`FEATURE_PAYMENTS` is on in development and tests, against the sandbox only.**
  Production refuses the sandbox with payments on, and a placeholder webhook secret.
- **Left open:**
  - BOOK-031: an amendment to a dearer stay is refused until payments can collect the
    difference (phase 7);
  - BOOK-039 and BOOK-042 have reconstructed text that phase 7's prompt may contradict;
    phase 7 settles them, and proves BOOK-019 and BOOK-041 again against a provider;
  - INV-D4 waits on partner feeds (phase 8).

**Phase 7 closed, with items left open; redirected by ADR-0010.** The platform does not take payment for
stays. Guests reserve for free, and owners and agencies pay a monthly listing fee per
listing, set by platform administrators. Build from
`docs/prompts/phase-07-listing-fees.md`, not the superseded
`phase-07-payments-and-ledger.md`.

- Slices 1 to 4b and 5a (boundaries, port, webhooks, ledger, commission, refunds, payout
  details) are merged. Their guest-money parts are switched off behind
  `FEATURE_GUEST_PAYMENTS`, not deleted, and their matrix rows read `withdrawn`.
- Payouts (slice 5b) sit unmerged on the local branch `feat/payouts-approval-execution`.
  Never merge it.
- Slice 2 is merged: free reservations. A booking is `requested`, holds its nights, and
  is accepted or declined by the listing organization's front desk; unanswered after
  `RESERVATION_RESPONSE_HOURS` (24), it expires by the sweeper or the next request for
  its nights. Guest payment is behind `FEATURE_GUEST_PAYMENTS`, off everywhere and
  refused in production; the dormant specs boot with `{ guestPayments: true }`. INV-A is
  re-proven on this lifecycle in `reservation-inventory.spec.ts`. INV-A6, INV-A4 and the
  confirmation races of INV-A2 in `stay-inventory.spec.ts` now run on the dormant path
  only; the evidence file says which test proves what. Since CR-001, INV-A6 is proven on
  free reservations too, in `reservation-inventory.spec.ts`.
- Slice 3 is merged with the core of slice 4: the fee schedule, invoices, a sandbox fee
  payment applied by a verified event, one paid period per paid invoice, and receipts.
  INV-B10 (INV-B13 since CR-001), INV-B11 and INV-B12 are verified, with a mutation
  run. Fee collection needs
  `FEATURE_PAYMENTS`, so production has none until [GATE-PSP].
- Slice 5 is merged: the publish gate and lapse (FEE-010 to FEE-012, FEE-015).
  - **Publication is gated on a fee being in force, not on `FEATURE_PAYMENTS`.** This is
    the product owner's answer, recorded in ADR-0010. No fee scheduled for an intent and
    currency means nothing is owed and the listing publishes. Production publishes
    normally until an administrator schedules the first fee.
  - **Scheduling the first fee never withdraws a listing.** It opens a one-month response
    window for listings already published. The billing job invoices them, and only an
    unpaid period that has ended is withdrawn, as `fee_lapsed`.
  - INV-D8 is reworded to "visible only while it stands for its listing fee". Its proof
    covers a lapse racing a renewal in both orders, with a mutation run.
  - **Scheduling a fee in production while `FEATURE_PAYMENTS` is off would withdraw
    every covered listing a month later, because nobody could pay.** The evidence file
    puts this to the product owner, with the currency loophole. Slice 6 refuses such a
    fee (FEE-017), and since phase 8's close listing fees pause (below).
- Slice 6 is merged: reconciliation, disputes and notifications, with three product-owner
  answers of 2026-12-13 recorded in ADR-0010.
  - **Scheduling a fee is refused while fee collection is off** (FEE-017,
    `LISTING_FEE_COLLECTION_OFF`).
  - **A fee is per intent, in the billing currency `LISTING_FEE_CURRENCY`** (FEE-018).
    A listing's price currency changes nothing it owes. No conversion enters an invoice
    or the ledger.
  - **A lost dispute is a chargeback** (FEE-019): the payment is reversed and its period
    ended by a record beside it, never edited. The listing lapses as `fee_lapsed`, and
    stays invoiceable. `listing_fee_periods_no_overlap` is now a trigger check over live
    ranges, with the same name.
  - Reconciliation runs, the finance queue and dispute evidence (PAY-050 to PAY-054).
    INV-B6 is verified for fees, without the prompt's "conversion".
  - `GET /listings/{listingId}/fee-standing` serves the billing screens (FEE-020).
  - The eligibility sweep walks the catalogue by cursor.
- Slice 7 closed the phase. It added one product-owner answer of 2026-12-14, recorded in
  ADR-0010.
  - **A listing is invoiced for the earliest dates it does not cover** (FEE-021), so a
    chargeback's gap before a paid period is billable. A shorter period costs the full
    monthly fee; there is no pro-rating. `listing_fee_invoices_one_per_period` is now a
    trigger over still-covered dates.
  - **`listing_fee_invoices_one_open` carries the safety of both lock-free overlap
    checks.** Read `invariants.md` (INV-B) before relaxing it.
  - **The expiry, fee lapse and fee billing jobs walk every page by cursor**
    (`LISTING_JOB_BATCH`).
- **Closed against the specification on 2026-12-14.** Phase 7 covers 114 IDs: PAY-001 to
  PAY-056, FEE-001 to FEE-021, MSG-012 to MSG-020, INV-B1 to INV-B12, INV-D8, BOOK-043 to
  BOOK-046, and the eleven BOOK rows ADR-0010 withdrew or its rule withdraws. 94 are
  `verified` or `withdrawn`; 20 are not.
  - **Built and proven (64):**
    - PAY-002 to PAY-004, PAY-006, PAY-008 to PAY-010, PAY-014 to PAY-018, PAY-020 to
      PAY-029, PAY-031 and PAY-050 to PAY-054, each proven for fee payments;
    - FEE-001 to FEE-012 and FEE-014 to FEE-021;
    - BOOK-028 and BOOK-042, and BOOK-043 to BOOK-046;
    - MSG-016;
    - INV-B1 to INV-B4, INV-B6, INV-B10 to INV-B12 and INV-D8.
  - **Withdrawn under ADR-0010 (30):** PAY-013, PAY-019, PAY-030 and PAY-032 to PAY-049;
    BOOK-019, BOOK-020, BOOK-032, BOOK-039 and BOOK-041; INV-B5 and INV-B7 to INV-B9.
    - ADR-0010's list was written against reconstructed text. Checked against the real
      statements, by the ADR's own rule:
      - seven rows it withdrew are not guest money, and are back in scope: BOOK-028,
        BOOK-029, BOOK-031, BOOK-037, BOOK-040, BOOK-042 and PAY-001;
      - seven it did not list are guest money, and are newly withdrawn: PAY-030,
        BOOK-032 and BOOK-039, and outside this phase ORG-024 to ORG-026 and ORG-028.
    - The seven newly withdrawn wait for the product owner's confirmation.
  - **Not built (4):**
    - PAY-005 and PAY-012, behind `[GATE-PSP]` and `[GATE-LEGAL]`;
    - PAY-055, behind `[GATE-PSP]`;
    - MSG-017: channel preferences and quiet hours.
  - **Open (16): 13 `in-progress` and 3 `implemented`.** Each waits on one or more of
    these:
    - a test: PAY-001 and FEE-013 (the custody scan skips Postman, notices and email
      text), PAY-007 (an invoice's items), BOOK-031 (the original snapshot after an
      amendment), MSG-018 (no credential or payment identifier in a notice);
    - a build or a document: PAY-011, BOOK-037, BOOK-040, MSG-013 to MSG-015 and
      MSG-020;
    - a product-owner decision: PAY-056 (is an invoice shown as paid a ledger figure?),
      BOOK-029 and BOOK-031 (can a free reservation be amended?);
    - a provider: MSG-012 (SMS and push; withdrawn by CR-002, its other channels now MSG-029), MSG-019 (bounces and complaints);
    - the frontend's half: PAY-001, PAY-011 and PAY-056.
  - **INV-B10 no longer proves its statement.** It is verified as ADR-0010 reworded it,
    for a fee receipt. The specification's INV-B10 is a receipt for any past booking,
    which a free reservation does not have. The product owner chooses whether to
    withdraw it or prove it for bookings. No invariant evidence changed. CR-001 settled
    this: see below.
  - **The specification has no listing fee.** The FEE rows, BOOK-043 to BOOK-046,
    INV-B11, INV-B12 and INV-D8 are ADR-0010's own IDs. CHG-001 and CHG-005 ask for a
    change request before such code merges. None was raised, and `SRS-PMTP-001` is still
    version 1.0. CR-001 has since been raised, taking it to 1.1.
  - The slice 6 currency change is breaking in meaning. The next release must carry
    the release note in the close-out.
- **Since the close: CR-001, baseline 1.1** (`docs/specs/SRS-PMTP-001-CR-001.md`). It
  settled two findings, and the work it created is merged:
  - **A free reservation may be amended,** by the guest, while requested or accepted
    and before arrival. It owes nothing, so a dearer stay is accepted. A request keeps
    its deadline. One transaction takes the new nights before it gives back the old.
    - INV-A6 is proven on it, with a mutation run.
    - BOOK-031 is `verified`.
    - BOOK-029 stays `in-progress`: an amendment has no approval state. Whether the
      host must approve one is the product owner's question.
    - A guest-payment booking still refuses a dearer amendment
      (`AMENDMENT_REQUIRES_PAYMENT`).
  - **INV-B10 is withdrawn, and the fee receipt is INV-B13,** `verified` by a new test.
  - Of the 20 phase 7 rows open at the close, 19 remain.
  - CR-001's impact table still calls INV-B10 "Pending". That is for the product owner
    to correct.
- **Since phase 8's close: listing fees pause while fee collection is off** (FEE-010 to
  FEE-012, FEE-017, FEE-020, INV-D8; the product owner, later on 2026-12-15).
  Switching payments off must never take down the catalogue.
  - **The clock that lapses a listing counts no time while collection was off,** and
    resumes without resetting. It is the month before the cover ends, or the response
    window. A listing lapses later by exactly the time collection was off within it.
  - **Between a cover's end and the moved lapse the listing is `overdue`:** public and
    in standing, so the lapse job and `listings_fee_lapse_only_when_unpaid` leave it,
    but it may not publish again without paying.
  - A listing lapsed before collection stopped stays lapsed. A cover a chargeback ended
    has no clock.
  - **`fee_collection_pauses` and `pmtp_fee_clock_reaches` are one clock for both fee
    kinds.** The lapse, billing and reminder jobs record the pause first; billing
    invoices nothing while it is off, and no longer fails its run.
  - **An overdue listing's days past its cover are not invoiced, on purpose** (the
    product owner, later still on 2026-12-15). FEE-021 bills from today. The listing was
    public on those days only because the platform could not take money. FEE-021 bills
    dates a customer left uncovered, and an outage is not that. Never make overdue days
    follow FEE-021; the evidence file has the reason.
  - **INV-D8 is at the limit of one statement.** It names four ways to stand, each a
    product-owner decision. A fifth exception means restating it around the property
    they share, never adding a clause (phase 7's evidence, at its end).
- Evidence and close-out: `docs/requirements/evidence/phase-07-payments-and-ledger.md`,
  with the CR-001 follow-up and the listing fee pause at its end. Each row's judgement
  against its statement, and what blocks it:
  `docs/requirements/evidence/srs-pmtp-001-reconciliation.md`.

**Phase 8 closed, with items left open.** All five slices are merged, and the close of
2026-12-15 judged every row against the specification, not the prompt, which predates it
and leaves out ADS-007, ADS-010, ADS-011, ADS-025, ADS-026, ADS-027 to ADS-030, PRT-019,
PRT-021, and most of ANL-013 to ANL-025.

- **Slice 1, storefronts (ADS-001 to ADS-006).**
  - **A storefront is public only while the publish gate's organization conditions
    hold.** Both call `EligibilityQueries.organizationConditions`; do not write a second
    set.
  - **ADS-006 is behind `[GATE-LEGAL]`.** The storefront content standard is a marked
    placeholder; production refuses it at boot (`STOREFRONT_CONTENT_STANDARD_VERSION`).
    Counsel's wording goes in as a new version, with no code change.
  - **The reconciliation sent ADS-001 and ADS-004 back to `in-progress`.** The
    storefront has no branches, coverage areas or contact route, and displaying the
    licence is the frontend's half.
- **Slice 2, advertising (ADS-008 to ADS-019), and FEE-013.**
  - **The budget cap (ADS-014) is the database's.** A delivery is a row. Its trigger
    prices it under the campaign's row lock and adds the charge in place, and a CHECK
    keeps the spend within the budget. Read the trigger's lock order (organization,
    listing, campaign) before changing it: the first order deadlocked against a budget
    change.
  - **No campaign starts while fee collection is off** (`ADVERTISING_BILLING_OFF`),
    mirroring FEE-017, so production has no advertising until [GATE-PSP]. Bills are
    receivables in phase 7's ledger (`advertising_billed`); collecting them is not
    built.
  - **Campaigns share search's promoted slot, cap and label.** There is one label, and
    no parameter removes it.
  - **ADS-019 is behind `[GATE-DPIA]`.** `FEATURE_THIRD_PARTY_AD_TRACKING` is refused in
    production at boot, and nothing reads it.
  - **The custody scan (FEE-013) reads every string a user can read,** and never this
    repository's design documents: the product owner's decision.
  - ADS-007 and ADS-027 to ADS-030 are in no slice of the prompt, and are not built.
- **Slice 3, subscriptions (ADS-020 to ADS-026, ORG-027 as CR-001 amends it).**
  - **A subscription grants capability, never listings.** Four entitlements: promoted
    placements, analytics depth, feed access and staff seats. Nothing counts listings,
    and no subscription change touches one. Never make the publish gate, the listing
    fee or search read a subscription; the supply tests in `subscriptions.spec.ts` fail
    if anything does.
  - **Entitlements are read on every request, never cached** (ADS-021), by
    `pmtp_organization_entitlements` through `OrganizationEntitlements` in the fees
    module's `public.ts`. Gate a new capability there and only there: slices 4 and 5
    gate feed access and analytics depth. Ad delivery reads them once per organization
    per request (`holdingPlacement`), never once per campaign, and never across requests.
  - **Advertising needs a subscription that grants the slot;** the baseline grants none.
    Seats are unlimited unless `SUBSCRIPTION_BASELINE_STAFF_SEATS` is set, and a lower
    count never removes anyone.
  - **Nobody subscribes while fee collection is off** (`SUBSCRIPTION_BILLING_OFF`), so
    production has no subscriptions until [GATE-PSP].
  - Calendar months, invoiced seven days ahead; dunning on days 0, 3 and 7, and the
    entitlements end on day 14. No proration and no refund, ever.
  - **Three rules the product owner set on 2026-12-15** (ADR-0010), built at the close,
    the first revised later that day:
    - **An upgrade is in force at once, and priced from the next invoice.** A version
      dearer per month raises each month still covering a later date, by a row beside it
      (`subscription_period_upgrades`), a month paid in advance and a trial included. No
      month starts or ends, and nothing is invoiced, prorated, refunded or forfeited. Any
      other plan change waits for the next month, or longer under the carry rule below.
      - The close's rule, a fresh month at the full price, penalised spending more, and
        is gone. Its `subscription_period_endings` stays: nothing writes it, and readers
        honour its rows.
      - Upgrading and cancelling before the next invoice is a window the product owner
        accepted: one partial month of the difference, once. Build no guard against it.
      - **An upgrade is carried by one invoice before a downgrade takes effect** (later
        still on 2026-12-15). A cheaper version asked for before an invoice at the
        upgraded price is paid applies from the month after the next invoice, so an
        upgrade always costs at least one month at the dearer rate.
        `organization_subscriptions.scheduled_from` holds that month (`nextPlanFrom`), and
        `subscription_invoices_upgrade_carried` refuses a cheaper invoice before it.
      - **That is not a change of mind about the window.** Upgrading and changing back,
        repeated monthly, was never accepted, and is closed. Keep the two apart in any
        changelog. An upgrade kept, or changed back after paying an invoice at its price,
        is invoiced exactly as before.
      - **The immediate upgrade belongs to the organization, once until it is paid
        for** (2026-12-16). Until an invoice at an immediate upgrade's price is paid, the
        organization's next upgrade waits for its invoice, on any subscription, so
        cancelling and subscribing again does not reset it. One flag: a row of
        `subscription_immediate_upgrades` not yet carried (`_one_uncarried`), checked
        once in `changePlan` and carried in `pay()`. At commit,
        `organization_subscriptions_upgrade_recorded` refuses an upgrade in force without
        its row. A waiting upgrade is in force with the month its invoice pays for, never
        before the payment. The view says which applies (`immediateUpgradeAvailable`).
        Once the carrying invoice is paid, an upgrade is in force at once even over a
        change back still waiting for its month, and clears it.
      - **Upgrading every other month is accepted** (2026-12-16): bounded at half the
        difference, for a deliberate action every month. Revisit it only when a real
        customer is seen doing it. "Repeated" pins it; keep that test.
    - **A lost dispute is a chargeback**, in FEE-019's shape: the payment reversed once,
      the month it bought ended by `subscription_chargebacks`, and the entitlements ending
      with it, with no dunning. Proven by concurrent transactions in both orders and a
      mutation run; `subscription_chargebacks_reversed` holds the reversal at commit.
      - **It gives back the immediate upgrade the payment carried** (2026-12-18): the
        upgrade is recorded again beside the chargeback (`reinstates_id`), never by
        editing the carried row, and the carry rule reads it as before. An invoice
        already paid at its price, carrying no other, carries it at once; otherwise it
        is the flag again. An invoice carries one upgrade (`_one_per_invoice`). A flag
        already set stays set: courtesies are not counted.
        `subscription_chargebacks_upgrade_reinstated` holds it at commit. **Whoever reads
        the flag to carry, record or spend it takes `lockUpgradeFlag` first,** after the
        subscription's lock: a payment and a chargeback on two subscriptions of one
        organization otherwise each read it blind.
    - **Dunning stops while fee collection is off.** The billing job records each stretch
      in `fee_collection_pauses`, and `pmtp_dunning_clock_reaches` counts only the time
      collection was on. It resumes without resetting, and never revives a lapse.
  - **A period's row is never edited.** An upgrade's raise and a chargeback are rows
    beside it. Read what a period still covers, and on which version, through
    `pmtp_subscription_live_periods` and `pmtp_subscription_cover`, never its granted
    range or its own version.
  - **A chargeback's gap before a paid month is not invoiced, on purpose.** A
    subscription is capability over time: nobody had access during the gap, so there is
    nothing to invoice. Never make subscriptions follow FEE-021; the evidence file has
    the reason.
  - Not built: storefront tiers and advertising credits (ORG-027 and ADS-020 stay
    `in-progress`), the frontend's half of ADS-025, and LEG-022 (`[GATE-LEGAL]`).
- **Slice 4, partners and the feed (PRT-001 to PRT-014, PRT-023 to PRT-031, INV-E1 to
  INV-E5).**
  - **A partner item is built in `partner-feed-fields.ts` and nowhere else,** from the
    public view, one catalogued field at a time. Never spread, return or serialise an
    object into a partner payload. INV-E1's tests add a column, an entity property and a
    view field, and fail if any reaches the feed.
  - **A partner key works on `/api/v1/partner/` alone.** `PartnerSurfaceGuard` refuses it
    on every other route (`PARTNER_SURFACE_ONLY`), and the partner surface takes no
    session.
  - **Access is decided at every request** from the contract's instants and the clock. No
    job revokes anything (PRT-007), and the default scope is empty.
  - **A partner is offered an organization's listings only while its plan grants
    `feedAccess`.** That never changes who sees a listing. An upsert is offered again at
    the read, so a withdrawal is a delete at the next read. The sync job writes it within
    `PARTNER_FEED_SYNC_SECONDS`.
  - **Production refuses `FEATURE_PARTNER_FEED` and `FEATURE_CHANNEL_SYNC` at boot**
    ([GATE-PARTNER]). The one channel slot reports `unconfigured`, and no adapter exists.
  - **No marketplace is named anywhere a user reads** (INV-E5).
    `integration-claims.spec.ts` fails on any new file that names one. Only the
    specification, the phase prompt and the matrix are exempt, because they state the
    rule.
  - INV-D4 is verified. INV-D7 is proven for payment details, on the partner and index
    surfaces too.
  - **ADR-0008 was revisited, and stays Accepted.** Row-level security stays deferred. A
    database role for partner reads is owed before the first production partner
    credential.
- **Slice 5, referrals and analytics (PRT-015 to PRT-022, INV-E6, ANL-001 to ANL-025).**
  - **Referral tracking is behind `[GATE-DPIA]`.** Production refuses
    `FEATURE_REFERRAL_TRACKING` at boot, and a placeholder `REFERRAL_SIGNING_SECRET`
    whenever it is on. No cookie: the frontend keeps an anonymous arrival's token and
    claims it after sign-in.
  - **INV-E6 is the database's:** `referral_attributions_once`. The use-case's look first
    is an optimisation; never rely on it, and never relax the constraint.
  - **Last touch only (DEC-21).** If the last touch's terms do not count a conversion,
    nobody is credited; an earlier partner never inherits it. Exclusions (bot, internal,
    self-referral) apply at the arrival and again at the conversion. The written rule a
    partner is shown is `docs/partners/referral-attribution.md`; change both together.
  - **`earnedCommission` is `null`.** No partner commission exists; PRT-021 waits on the
    product owner.
  - **An analytics event is built in `analytics-taxonomy.ts` alone,** from an outbox
    event, one declared property at a time. The code, `docs/analytics/event-taxonomy.md`
    and the database's list are held together by a test. A breaking change is a new
    version beside the old one: never edit a pinned schema or its pin (ANL-005).
  - **Money is never an analytics event.** Revenue is read from the ledger, per currency
    and kind, net of reversals, never summed across currencies.
  - **A conversion names two stages within one transaction type.** Never add a figure
    that merges leads, viewings, bookings or payments (ANL-008).
  - **Analytics imports only its allowlist** (`analytics-boundary.spec.ts`). Nothing is sent
    to a third party: that is `[GATE-DPIA]`'s decision, not a dependency's (ANL-024).
  - Not built: commission, the agent's own view, staff and operational dashboards,
    exports, suppression (owed before any benchmark figure), and the retention purge
    (`[GATE-LEGAL]`).
- **Closed against the specification on 2026-12-15.** Phase 8 covers 86 rows: ADS-001 to
  ADS-030, PRT-001 to PRT-031 and ANL-001 to ANL-025, with INV-E1 to INV-E6.
  - **Built and proven (57):**
    - ADS-002, ADS-003, ADS-005, ADS-006, ADS-008 to ADS-011, ADS-013 to ADS-019,
      ADS-021 to ADS-024 and ADS-026;
    - PRT-001 to PRT-019, PRT-022, PRT-023 and PRT-031;
    - ANL-001 to ANL-010, ANL-012, ANL-013, ANL-016, ANL-019 and ANL-024.
  - **Withdrawn (0 whole rows).** Three clauses are withdrawn:
    - ADS-020's listing quota and ADS-022's, by CR-001;
    - ANL-011's commission and host earnings, by the product owner.
  - **Not built (11):**
    - ADS-007;
    - ADS-027 and ADS-029, for missing text: no advertising policy, and no list of which
      preferences are discriminatory;
    - PRT-027 to PRT-030, behind `[GATE-PARTNER]`;
    - ANL-017, ANL-018, ANL-021 and ANL-022.
  - **Built in part (18).** Each waits on:
    - a gate: ADS-028 and ANL-023 on `[GATE-LEGAL]`, PRT-020 on `[GATE-DPIA]`;
    - the product owner: PRT-021's commission, which is deferred, and PRT-026's written
      verification;
    - missing text: ADS-020's storefront tier and advertising credits, and ANL-025's
      statutory report;
    - the frontend's half: ADS-004, ADS-012, ADS-025, PRT-024 and PRT-025;
    - a build: ADS-001, ADS-030, ANL-011 (the value of stays reserved), ANL-014, ANL-015
      and ANL-020.
  - INV-E5 stays `in-progress`, for the admin interface and marketing copy, which are
    outside this repository.
  - **ADM-012 to ADM-033**, which the prompt also lists, are in no slice, have no matrix
    row, and are not built.
  - **Owed before a partner is real:**
    - `[GATE-PARTNER]`;
    - a database role for partner reads;
    - the access log's audit period, `[GATE-LEGAL]`;
    - `[GATE-DPIA]` for referral tracking;
    - PRT-026's written verification.
  - **Owed before an advertiser is real:** `[GATE-PSP]`, `[GATE-DPIA]` for third-party ad
    tracking, and ADS-027's policy.
  - **Owed before an organization relies on a storefront or a subscription:**
    `[GATE-LEGAL]` for the storefront content standard and for LEG-022.
  - **The close's three questions were answered later on 2026-12-15:**
    - the upgrade rule was revised, so a month paid in advance runs out on the better
      plan;
    - an upgrade creates no invoice, so nothing lapses 14 days after one;
    - a chargeback's gap is deliberately not invoiced.
  - **The repeated upgrade is closed** (later still on 2026-12-15): an upgrade is carried
    by one invoice before a downgrade takes effect. The three questions it left were
    answered on 2026-12-16, in phase 8's evidence at its end:
    - upgrading every other month is accepted, as known and bounded;
    - cancelling and subscribing again is closed: the immediate upgrade is the
      organization's, once until it is paid for;
    - a subscriber pays for its pause days, exactly as built. **The platform does not
      raise new charges for its own outage, and it does not discount a month a customer
      received in full.** The listing's overdue days would have been an extra invoice
      for outage days; a subscription month that overlaps a pause is an ordinary month.
      The sentence stands beside both, in both evidence files. Never make one match the
      other.
  - **The v0.8.0 release note is `docs/releases/v0.8.0.md`,** covering #55 to #59. The
    release workflow does not read it: whoever cuts the release puts it on the release
    page, as the file says. A tag is pushed only when the product owner asks for the
    release by version.
- Evidence and close-out: `docs/requirements/evidence/phase-08-distribution-and-analytics.md`,
  with the follow-ups of later on 2026-12-15 and the per-organization rule of 2026-12-16
  at its end.

**Since phase 8: conversations about bookings, live chat and a shortlist** (2026-12-17,
MSG-001 to MSG-005, LEAD-026, SEA-034, ADR-0011).

- **The WebSocket delivers and never writes.** Messages go in by `POST` alone. The
  sequence, given under the conversation's row lock, is the guarantee; the socket is a
  convenience. `docs/engineering/live-chat.md` is the protocol.
- **Every delivery is decided again** against the database: the session, then the policy.
  Never deliver on what was true when the socket opened.
- A conversation is about a lead or a booking, never both (`conversations_one_context`).
  Contact details are not masked once a booking is accepted.
- **The deployed frontend refuses a response with a field it does not know.** Adding one
  to a response it already reads breaks that screen until its contract checker is fixed.

**The back office, notifications and dated search** (2026-12-17, ADM-001, ADM-008,
MSG-029, SEA-005).

- **`GET /admin/*` lists people, organizations, listings, bookings, the audit trail and an
  overview,** each to the staff roles that need it. The roles stay separate (ADM-001): "full
  access" is one account that holds every staff role.
- **`/me/notifications` is one person's own list,** written by outbox handlers in the
  database's own transaction. Nothing pushes it; a client asks for the unread count.
  `docs/engineering/notifications.md`.
- **`pmtp_stay_offers` is the one rule for what a dated search returns.** The list, the map,
  the total and `unitsLeft` read it. Change it together with `stayProblems`;
  `stay-search.spec.ts` holds them to each other.
- **`unitsLeft` is null for a single unit and above 5,** on purpose: phase 4's evidence, at
  its end, has the reason.
- **NFR-002 and SEA-012 are `in-progress`** (2026-12-18). A dated map over a city holding
  all 62,500 short stays takes 1.1 s on CI, not 600 ms, and a country with nothing left
  1.7 s. Both are held to ceilings (1,600 and 2,500 ms) that catch a regression and meet
  nothing. Never call them budgets met, and never mark either row `verified` until a
  candidate is cheaper: phase 4's evidence, at its end.
- **A unit's "slots" are its `capacity`.** It has been in the API since phase 3.

**Lists, counts and one person for staff** (2026-12-18, after v0.9.0;
`docs/requirements/evidence/lists-and-counts.md`).

- **A list's filters apply the rule its rows show.** An offer's status filter reads an
  expired open offer as `lapsed` (`whereOfferStatusIn`, after `offerStatusAt`); the unread
  filter is `unreadCounts`'s rule (`UNREAD_BY_READER`). Change one and you change both.
- **A cursor belongs to its sort** (`ordered-page.ts`). `newest` keeps the old cursor, so a
  client that never sorts sees no change. A timestamp a list sorts by must be written
  from the application clock: a cursor carries milliseconds.
- **Each count is its list's**, counted by the module owning the rows, in the list's scope
  and under its permission (`ReservationCounts`, `ListingCounts`, `LeadCounts`,
  `ViewingCounts`). The `dashboards` module owns no table. Never cache a count.

**Staff enforcement: two-step verification resets and direct take-downs** (2026-12-18;
`docs/requirements/evidence/staff-enforcement.md`).

- **A reset of someone's two-step verification takes two people** (ACC-030). An
  administrator or support agent asks; a different administrator, having checked the
  person's identity out of band, completes it and says how. Both need a fresh step-up.
  `mfa_reset_requests_two_people`, `_checked` and `_in_time` hold it in the database.
  Never let one person do both, and never reset without the audit row and the notice to
  the account's own address, which `StaffActions.record` writes in the same transaction.
- **A staff account's two-step verification is never reset:** take its roles away first.
  `mfa_factors_staff_keep_one` refuses it anyway.
- **A direct take-down is a moderation decision like any other** (ADM-019):
  `POST /moderation-takedowns` is appealable, and reversed by an appeal overturned. Every
  take-down carries a category (`moderation_decisions_takedown_coded`, `NOT VALID` for the
  history: never `VALIDATE` it).

**Support cases and warnings** (2026-12-18, ADM-019, ADM-022 to ADM-024;
`docs/requirements/evidence/support-and-warnings.md`).

- **A warning restricts nothing** (ADM-019). It is a record with a reason code, given and
  withdrawn under a suspension's rules, and withdrawn by its own columns, never deleted
  (ADM-023). Its owner is told the category and that they appeal by opening a support case
  about it (`category: appeal`), one open at a time (`support_cases_one_open_appeal`).
- **A case's history is never edited** (`support_case_entries_append_only`). The requester
  never sees a note or who on staff did anything: the presenters decide, from whether the
  reader may write a note. A member of staff with a case of their own is its requester.
- **The support module reads identity and bookings, and nothing reads it.** Keep it that
  way: the impersonation slice needs identity to ask support about a case, and must not
  make the two modules import each other.
- **Nobody is told when staff answer a case.** A new notification kind is a new enum
  value the deployed frontend may refuse; add one with the frontend, not before.

**Viewing the site as a user** (2026-12-18, ADM-025 to ADM-027;
`docs/requirements/evidence/impersonation.md`).

- **The token only reads.** `AccessTokenGuard` refuses every method but `GET` and `HEAD`
  (`IMPERSONATION_READ_ONLY`) after auditing it, on every route, public ones included. A new
  `GET` must not write: a read that writes is a hole in this, and the ad delivery was one
  (`AdDelivery.servesTo` serves no campaign to an impersonated request).
- **Every request decides it again,** from the database: the impersonation, its consent and
  case through `ImpersonationGrounds` (support registers the resolver, so identity never
  reads support's tables), then both people's standing. Never cache any of it.
- **Its token is typed `impersonation`, never `access`.** `AccessTokenService.verify` and
  `LiveSessions` take access tokens alone; only the guard reads the other kind, through
  `verifyBearer`. Keep a new reader of bearer tokens on `verify`.
- **Its requests are support's in the audit trail** (`actor_type` `support`, the member of
  staff as actor), and every response carries `X-Impersonation-Id`.
- **Consent is asked for always,** and ADM-027's fraud exception is not built: the person
  is always told.

**Settings and feature switches** (2026-12-18, ADM-028 to ADM-032;
`docs/requirements/evidence/settings-and-switches.md`).

- **A setting is read at every use, never cached,** through `PlatformSettings` in the
  settings module's `public.ts`. Its value is its latest applied change, or the
  environment's while it has none. A new runtime setting goes in `catalogue.ts`, the
  contract's `SettingKey` and `pmtp_setting_value_valid` together; `catalogue.spec.ts`
  holds them to each other and to the environment schema.
- **A feature switch only ever turns a feature off.** A feature is on while its
  `FEATURE_*` is on and no switch has turned it off. `featureOn` answers `false` for a
  feature the environment has off before it reads anything, and the database accepts no
  switch value but `false`. So nothing production refuses at boot can be turned on at
  runtime: never add a value that turns one on. A flag's variable and reader live in
  `src/config/feature-flags.ts`, so a flag nothing may act on (ADS-019) is named only in
  configuration.
- **Money, retention and legal compliance take two administrators** (ADM-032): the asker
  never approves (`setting_changes_two_people`), both step up, and the switches count as
  legal compliance. Whether turning a feature off should take one person is the product
  owner's question, in the evidence file.
- **A change is never edited or removed.** Each applied change is its setting's next
  version, taken under the setting's advisory lock and then the change's row lock, and
  `pmtp_setting_changes_guard` refuses one out of order. Going back is a new version
  (`restoresChangeId`, `followEnvironment`).
- **The settings module imports only audit and authorization,** so every module can read
  a setting. Keep it that way.
- Not runtime settings: rate limits, identity's lockout thresholds, the other retention
  periods. The fee schedule, plans, advertising rates and tax rules keep their own
  tables, changed by one administrator: also the product owner's question.

**Staging runs on Google Cloud** at `https://api.bytebeaconenterprise.com`, behind
Caddy, from `infra/staging/`. `docs/operations/deployment.md` is its record.

- **Staging is behind `main`** (2026-12-18). It runs `9965537`, dated search, since the
  frontend shipped Part 0 of its brief and accepts fields it does not know. It stays there
  until the frontend refreshes from the cookie (#77) and sends no `marketingSmsConsent`.
  A healthy staging box is no evidence that `main` deploys. "What staging runs" in the
  deployment doc says which commit and why; update it with every staging deploy.

- It runs `NODE_ENV=development`, because no malware scanner is contracted. Every
  production refusal is inactive there. **A working staging deploy is not evidence
  that production will boot.**
- It sends real email through Resend (`MAIL_DRIVER=resend`). Local development keeps
  `log`, and CI keeps `memory`. Email is the only channel: CR-002 withdrew SMS.
- **`APP_ROLE` defaults to `api`, which runs no background job.** A deployment of one
  container sets `all`. Staging ran its first day without it, and nothing left the
  outbox.
- **Staging is seeded** with `pnpm db:seed`'s world: ten synthetic accounts, one per
  role the frontend shows and one holding every staff role, fifteen listings with
  photographs, some of them units with a `capacity`, and a reservation in each state.
  Its credentials are generated on the VM, in `/srv/pmtp/seed/`, mode 600, and go to the
  product owner, never into the repository. `docs/operations/local-development.md` says
  what the seed builds, and how a re-run treats rows the database never lets it delete.
- **pgAdmin shows staging's database, read-only and off the public internet.**
  `infra/staging/open-pgadmin.command` tunnels to it. It uses the `pmtp_viewer` role; never
  give it `pmtp`, which is a superuser and gets past every guard.

**The integration suite runs in parallel, one database per worker** (2026-12-19). Each
worker's database is migrated from nothing and dropped after the run, and each worker has
its own Redis index (`test/test-workers.ts`).

- **A race test waits for a lock wait it can see,** never for a fixed pause. It names
  the pid, or says `datname = current_database()`, because `pg_stat_activity` covers
  every worker's database.
- **A race that cannot do that goes in the serial lane,** with its reason, in
  `docs/engineering/testing-strategy.md`. Two are there today: PROP-006's simultaneous
  units and PAY-033's racing refunds.
- **A change to the harness re-runs the INV-A guard mutations and the forced lost-race
  mutations under the split.** The record and the runner's shape are in
  `docs/requirements/evidence/parallel-integration-suite.md`.
