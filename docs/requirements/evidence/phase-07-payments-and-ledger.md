# Phase 7 evidence: payments, ledger, refunds and reconciliation

**Phase 7 is in progress.** Slice 1 merged at `02afbd7`. Slice 2 covers signed payment
deliveries, asynchronous processing, ordering and missed notifications. INV-B1 through
INV-B5 have evidence. INV-B6 still needs the mixed booking, payment, commission,
partial refund and dispute run. The newest handoff is at the end of this file.

## Handoff, 2026-12-06

Work stopped at the user's request, part way through slice 1 of 7.

**Branch:** `feat/ledger-and-payment-boundaries`, pushed. No pull request was opened,
and none should merge as it is: a half-built ledger on `main` is worse than an unmerged
branch.

**Slice 1, the ledger and the payment boundaries: code-complete, not verified as a
whole.** It is in commit `76b6ae6`.

- **The migration:** `1796400000000-Ledger` adds currencies, ledger accounts, postings,
  lines, conversions and finance alerts. The database enforces:
  - append-only tables;
  - a deferred balance trigger: every declared line is present, the lines sum to zero,
    and a reversal mirrors its original exactly;
  - composite foreign keys that keep every line in its posting's and its account's
    currency;
  - a unique idempotency key on every posting.
- **The `ledger` module** has:
  - posting, reversal and conversion;
  - a trial balance for any instant;
  - an hourly job that raises a finance alert on any imbalance;
  - a finance API under `/admin`. A person's own entry (`ledger.adjust`) needs a fresh
    step-up.
- **Contracts:** `ledger.ts`, `LedgerPostingKind`, `FinanceAlertKind`, two account types,
  three audit actions, and `POSTING_ALREADY_REVERSED`.
- **Boundaries:**
  - `PAYMENT_PROVIDER` accepts only `sandbox`;
  - production refuses `FEATURE_PAYMENTS` until `[GATE-PSP]` closes, and both existing
    guards stay;
  - scans for custody language (PAY-001) and card-shaped fields (PAY-002).

**What ran:**

- Passed:
  - the ledger, authorization and config unit specs, with `pay-boundaries.spec.ts`
    (1,115 tests);
  - `test/integration/ledger.spec.ts` (20 of 20);
  - `test/e2e/finance.e2e-spec.ts` (5 of 5);
  - `pnpm lint`, and Prettier on every changed file.
- `pnpm typecheck` passed before the last few small edits and has not run since.
- **Never run on this branch:** `pnpm verify` as a whole, the full integration, e2e and
  realtime suites, the build, and the migration's `down()` through `db:revert`.

**Half-done, needed before slice 1 can merge:**

- traceability matrix rows for PAY-001 to PAY-003 and PAY-024 to PAY-031, with PAY-030's
  reconstructed text marked †;
- this file's evidence sections;
- the migration applied to a populated database.

**Not started:** slices 2 to 7. These cover:

- the payments module: webhook inbox, raw-body and timestamped signatures, asynchronous
  processing and polling;
- postings at capture, and commission at confirmation;
- booking figures from the ledger;
- refunds, payouts and reconciliation runs;
- disputes;
- BOOK-031, BOOK-039 and BOOK-042;
- MSG-012 to MSG-020;
- the zero-sum mixed run and the negative control.

**Not committed anywhere:**

- `docs/testing/` is untracked and is not this session's; it was left alone.
- The session's test database `pmtp_phase7_test` and its scratch verify script exist only
  on this machine.

**Worth knowing:** `evaluate.spec.ts` changed in two places:

- its pinned step-up set now includes `ledger.adjust`;
- its concealment check now reads "account actions conceal" rather than "everything but
  staff actions". Every existing case is unchanged.

**First thing the next session should do:** check out the branch and run `pnpm verify`
against a test database of its own, reading every exit code. Fix whatever fails, then
add the matrix rows and evidence. Only then open the slice 1 pull request, recording that
it carries a migration and contract changes.

## Slice 1 evidence, 2026-12-08

### Database upgrade

PostgreSQL 16.10 applied `Ledger1796400000000` to a fresh schema. For the populated
upgrade, a second database ran the Phase 6 code from `09244c7`. Its booking cancellation
integration test created six users, a listing, a booking, a verified sandbox payment of
145,000 GHS minor units and a **requested** refund of 72,500. On the slice branch,
`pnpm db:migrate` reported `1 migration(s) applied.` All 397 data rows across the
81 pre-existing tables compared equal before and after, excluding the migration journal.
There were 157 seeded currencies and zero ledger postings. Reading historical booking
money from the ledger requires a later, evidenced transition for legacy records.

On a separate seeded copy of the Phase 6 schema, the built migration scripts applied,
reverted and reapplied the ledger migration (one migration each way). Both synthetic
accounts survived all three operations. PostgreSQL reported the ledger absent after the
revert and 157 currencies after reapplication.

### Boundaries and authorization

`test/unit/pay-boundaries.spec.ts` inspects the DTOs, contracts, OpenAPI document,
migration columns and redaction keys. `env.schema.spec.ts` exercises the sandbox-only
provider configuration and the production guards. Local tests exercise the deterministic
sandbox.

For ACC-029 the baseline had ten step-up actions. Credential change, revoking a session,
personal data export, MFA enrolment, activation, removal and recovery-code regeneration,
and account closure concealed a stranger's target. Granting and revoking a staff role
returned an open refusal. All ten outcomes were identical under both versions of the
assertion. The test now retains its original concealment default with an explicit
exception for the new staff operation `ledger.adjust`. The finance HTTP suite checks the
operator role, step-up, authentication and refusal before any financial write.

### Posting, currency and replay evidence

`test/integration/ledger.spec.ts` submits SQL directly to PostgreSQL. It checks both
posting currencies and account currencies, exact reversals, the count and sum of lines
at commit, and independent UPDATE and DELETE attempts against entries and lines. A
historical trial balance excludes future postings and reconciles GHS and USD separately.
The hourly worker's check runs clean on balanced data, then raises one posting alert
and one currency alert for a deliberately injected imbalance. A repeat deduplicates them.

ADR-0004 requires originating-event uniqueness. The handoff code constrained only the
posting key, which allowed one event to post the same effect twice using different keys.
PostgreSQL now enforces both the key and `(source_type, source_id, kind)`. Capture and
commission are separate effects. The two legs of a conversion record their source
direction and share the conversion ID. Tests exercise alternate keys for one event,
one key for different events, and five racing writers for the same movement.

A finance conversion also used to generate a fresh key inside the transaction. It now
derives the posting key from the operator and the supplied HTTP key and stores a digest
of the request. The HTTP test discards the replay record, retries and compares the
entire response. One conversion and one audit entry remain. A changed request conflicts.
`allocation.spec.ts` splits 10,001 into 1,500, 250 and 8,251 and sums all three back
to 10,001. Agreement selection and actual commission posting remain later work.

### Reconstructed requirement text (†)

PAY-030 is the only reconstruction in this slice. ADR-0004 specifies integer minor units,
ISO currency and stored exponents. The Phase 7 prompt leaves PAY-030 unnumbered in its
ledger description. The mapping to this ID requires product-owner confirmation.

### INV-B6 database negative control

The same 30-test ledger integration suite ran against two freshly migrated schemas.
The intact schema passed 30/30 (exit 0). In a disposable worktree, the test setup then
dropped the four triggers below immediately after running migrations, before starting
the tests. No production migration, constraint definition or assertion was changed
between the two runs.

```sql
DROP TRIGGER ledger_postings_append_only ON ledger_postings;
DROP TRIGGER ledger_lines_append_only ON ledger_lines;
DROP TRIGGER ledger_postings_balanced ON ledger_postings;
DROP TRIGGER ledger_lines_balanced ON ledger_lines;
```

The mutated run exited 1 with **8 failed, 22 passed**. All eight tests that directly
exercise those triggers failed. Each row below names one independent test case.

| Guard                | Failed case                                                 | Outcome after removal                                                       |
| -------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------- |
| Posting immutability | Update a posted header's reason                             | Update accepted.                                                            |
| Posting immutability | Delete a posted header                                      | The line foreign key refused deletion; the append-only refusal disappeared. |
| Line immutability    | Double the amounts on committed lines                       | Update accepted.                                                            |
| Line immutability    | Delete committed lines                                      | Delete accepted.                                                            |
| Deferred balance     | Commit a debit and credit differing by one minor unit       | Commit accepted.                                                            |
| Declared line count  | Declare three lines and insert two                          | Commit accepted.                                                            |
| Declared line count  | Append a new pair of balancing lines to a committed posting | Commit accepted.                                                            |
| Exact reversal       | Write a balanced reversal for only half the original        | Commit accepted.                                                            |

The remaining tests exercise other mechanisms, including source uniqueness, currency
foreign keys, account ownership, application-level validation and detecting corrupted
balances. The monitoring fixture injected its imbalance successfully in both runs.
INV-B6 remains in progress pending the mixed business workflow.

The four trigger definitions were restored in the disposable database and checked against
`pg_trigger`. All four were enabled. The normal test setup always installs the original
migration.

### Verification

The clean incoming checkout at `ff55b91` ran `pnpm verify` directly with exit 0.
It passed 1,810 unit, 762 integration, 290 end-to-end and 6 realtime tests.

The slice 1 candidate also ran `pnpm verify` directly with exit 0 on Node 22.
Formatting, lint, typechecking and build passed. The 59 unit files passed 1,810 tests,
36 integration files passed 772, 26 HTTP end-to-end files passed 290, and the two
realtime files passed 6. `pnpm docs:api` regenerated the 224-request Postman collection
and the OpenAPI document. Both verification runs used clean worktrees and isolated
PostgreSQL databases. The unrelated untracked `docs/testing/` files were outside those
checkouts.

### Slice boundary handoff

- **Branch** `feat/ledger-and-payment-boundaries`. This PR completes slice 1 of 7.
- **Outstanding** Slices 2–7. INV-B2–B4 and INV-B7–B10 await implementation. INV-B6
  needs the mixed business workflow. BOOK-031, BOOK-039 and BOOK-042 retain their
  Phase 6 wording and in-progress status. The booking figures in the upgrade fixture
  distinguish a verified capture from a requested refund. Preserve that distinction
  when introducing ledger-backed reads.
- **Uncommitted** The pre-existing `docs/testing/` directory belongs to separate work.
  All slice 1 source, generated contract changes and evidence are in this PR.
- **Next** After the squash merge, branch from updated `main` for the payments module.
  Start with the webhook route's raw-body parser, timestamped signature and durable
  inbox with atomic outbox delivery. Exercise valid, malformed, expired, duplicate,
  out-of-order and unmatched deliveries against PostgreSQL before closing those rows.

### Historical Actions blocker, resolved before slice 2

[PR #30](https://github.com/officialjwise/property-booking-backend/pull/30) is open on
`feat/ledger-and-payment-boundaries`. The implementation and evidence commit is
`0ca03be`. The local verification above passed. On that commit GitHub marked all five
required jobs failed. Quality, tests, contract, security and search performance each
had zero workflow steps. The contract and security check annotations both cite an
account payment failure or an Actions spending limit. The complete
[CI run](https://github.com/officialjwise/property-booking-backend/actions/runs/48107393961)
records the failure.

The account owner needs to restore Actions billing capacity. Then rerun CI on the
current PR head, watch all five checks and squash merge once green. Slice 1 is still
unmerged, `main` is at `09244c7`, and slices 2–7 have no implementation from this
session. The next session should check PR #30 before starting another branch.

## Slice 2 evidence, 2026-12-08

Slice 1 merged in [PR #30](https://github.com/officialjwise/property-booking-backend/pull/30).
All five jobs passed on [main at `02afbd7`](https://github.com/officialjwise/property-booking-backend/actions/runs/48120233961).

### Webhook contract and processing

The sandbox signs the delivery timestamp, a period and the original HTTP bytes with
HMAC-SHA256. The header is `X-Sandbox-Signature: t=<Unix seconds>,v1=<hex MAC>`.
The acceptance window is five minutes in either direction. Every retry needs a fresh
signature once that window expires. The original event occurrence time stays in the body.

The provider webhook now returns **202 Accepted** after the database commits its
receipt and outbox record. Consumers that previously used the synchronous result must
read the booking for its payment status. The acknowledgement's `duplicate` describes
the inbox identity. Each valid delivery has its own immutable bytes, signature and
receipt time. Only the first envelope for a provider event is scheduled. The existing
unique constraint on processed events also protects replay of pre-inbox events.
Unverified or unsupported bodies are refused before retention. The audit entry for an
authentication failure contains no body or signature.

The sandbox checkout remains an authenticated, keyed simulation for the booking owner.
Its new `timeout` outcome persists a capture in the fake provider's report and returns
`pending`. The worker polls missing reports once per minute and sends them through the
same authenticated inbox. Finance can inspect the operating mode through
`GET /admin/payment-provider`. The OpenAPI document and 225-request Postman collection
describe the sandbox contracts.

### Invariant evidence

- **INV-B2.** An independently computed HMAC vector distinguishes different encodings
  of the same JSON. Timestamp tests accept the exact 300-second boundary in both
  directions and reject 301 seconds. HTTP tests distinguish unsigned malformed JSON
  (401) from signed malformed JSON (422). Integration tests count the security events
  and check the absence of deliveries, applied payment events and queued work.
- **INV-B3.** Six concurrent signed deliveries produce six matching byte buffers,
  one inbox identity and one outbox record. Replaying the handler after confirmation
  yields one payment event, one confirmation event and booking version two. Forcing
  the outbox insert to fail rolls back all receipt writes and a subsequent retry succeeds.
- **INV-B4.** An older processing event delivered after a newer failure leaves the
  intent failed and the booking version unchanged. An older capture creates a finance
  item. For equal provider timestamps, success takes precedence over failure, then
  processing. The history includes applied events from before this migration.
- **INV-B5.** Tests recover a missed capture both within the hold and after expiry.
  The first confirms once. The late capture leaves the booking cancelled, the intent
  expired and one finance item, and the outbox sends the guest a notice. An unmatched
  delivery records the amount in a finance item linked to the verified event.

### Migration on populated databases

PostgreSQL 16.10 applied `PaymentInbox1796410000000` to the slice 1 cancellation
fixture. All 554 existing data rows across 87 tables compared equal before and after,
excluding the migration journal. A local revert and reapplication also succeeded.
A second database ran the slice 1 inventory test which rebooks nights after a hold
lapses. Before migration, both the historical and live intent were `created`.
The upgrade set the system-cancelled booking's intent to `expired`, using the recorded
hold end time. The active hold's pending booking kept its `created` intent.

### Repeated ledger negative control

On this slice the unmodified ledger suite passed **30/30** with the database guards
installed. A disposable setup dropped both append-only triggers and both deferred
balance triggers before running that same suite. It exited **1 with 8 failed and 22
passed**. The eight failing cases were:

1. `PAY-024: PostgreSQL refuses UPDATE ledger_postings SET reason = 'rewritten'`
2. `PAY-024: PostgreSQL refuses DELETE FROM ledger_postings`
3. `PAY-024: PostgreSQL refuses UPDATE ledger_lines SET amount_minor = amount_minor * 2`
4. `PAY-024: PostgreSQL refuses DELETE FROM ledger_lines`
5. `refuses at commit a posting whose lines do not balance (PAY-025)`
6. `refuses a posting missing a line it declared`
7. `refuses two balancing lines appended to an already committed posting`
8. `refuses a reversal that does not move every amount back exactly (PAY-026)`

All four trigger definitions were restored from the intact schema. PostgreSQL reported
all four enabled. The mixed business workflow is still required for INV-B6.

### Verification

On Node 22, the slice 2 worktree ran `pnpm verify` directly and exited **0**.
Formatting, lint, typecheck and build passed. The suites passed 1,815 unit tests
(60 files), 780 integration (37), 292 HTTP end-to-end (26) and 6 realtime (2).
Regenerating OpenAPI and Postman again from the final source produced identical
SHA-256 digests for both artifacts.

### Slice boundary handoff

- **Branch** `feat/payments-webhook-inbox`, based on slice 1 at `02afbd7`. This PR
  completes slice 2 of 7. Its requirement IDs come directly from the numbered Phase 7
  prompt. It adds no reconstructed requirement text.
- **Outstanding** PAY-019 still needs an operator resolution by rebooking or refund.
  INV-B6 is in progress and INV-B7 through INV-B10 await their corresponding slices.
  BOOK-031, BOOK-039 and BOOK-042 keep their Phase 6 wording and in-progress status.
- **Next** Branch from updated main for slice 3. Post the verified capture and the
  confirmation-time commission once per originating event. Test concurrent replay and
  transaction rollback against PostgreSQL before switching any booking figures to
  ledger-backed reads. The historical partial refund fixture has a request, not a settlement.
- **Uncommitted** All slice 2 implementation, generated contracts and evidence belong
  to this PR. The main checkout's pre-existing untracked `docs/testing/` is separate.

## Slice 3 evidence, 2026-12-10

Slice 2 merged in [PR #31](https://github.com/officialjwise/property-booking-backend/pull/31)
as `c1e044a`; post-merge CI on main was green before this branch was cut.

### What a verified payment posts

Both postings are written by `StayPostings` inside the serializable transaction that
applies the provider event, so they commit with the booking change and the
`payment_events` row or not at all.

- **Capture** (`payment_captured`). Every newly applied `payment.succeeded` posts:
  - a debit to `provider_clearing`;
  - a credit to `guest_prepayment_liability`, for the verified amount and currency.

  This happens whatever becomes of the booking: confirmed, late, mismatched,
  unmatched, an older capture, or a restriction failure. The provider holds that
  money, and until it is earned or refunded the platform owes it to the guest.
  - Source: `payment_event`, `<provider>:<provider event id>`.
  - Key: `payment_captured:<provider>:<event id>`.
  - Effective at the provider's `occurredAt`; external reference is the provider
    reference.
  - `payment.processing` and `payment.failed` post nothing.

- **Commission** (`commission_accrued`). Only when the event confirms the booking, from
  the same source and keyed `commission_accrued:<provider>:<event id>`. It releases the
  whole prepayment:
  - tax (additive tax lines plus tax shown inside a line) to `tax_collected`;
  - the platform's rate to `platform_revenue`;
  - the selling agency's mandate commission to its `supplier_liability`;
  - the rest to the host's `supplier_liability`.

  Rates apply to the total less tax. They are read as in force at the capture's
  `occurredAt`, not at processing time:
  - the platform's rate from the seller's commercial terms;
  - the agency's from the version of the mandate the listing was last published
    under at or before that instant.

  The terms id and version, mandate id and version, rates, base and tax are recorded
  in the posting's details.

- **Terms that cannot be applied.** Examples: rates that sum past 100%, a fixed
  commission in another currency, or no mandate from host to seller. In these cases
  the booking still confirms, no commission is posted, and a
  `commission_unresolved` finance alert names the booking. The prepayment stays in
  `guest_prepayment_liability` until finance settles it. Guessing a split would put
  money in the wrong account.

The split is `splitCommission` over `splitByBasisPoints`, largest remainder in
`BigInt`. The integration fixture is an odd three-way split:

- Base 127,391 minor units: 148,625 total less 21,234 tax.
- 10% to the platform: 12,739.
- 2.5% to the agency: 3,185. It gets the leftover unit, as the largest dropped
  fraction (.775).
- The rest to the host: 111,467.

Together the parts are exactly 127,391. The unit spec also checks every odd total
from 1 to 2,001 against six rate pairs. No minor unit is lost or made.

### Invariant evidence

`test/integration/stay-postings.spec.ts` (8 tests) runs against real PostgreSQL:

| Case                                                                                     | Proves                   |
| ---------------------------------------------------------------------------------------- | ------------------------ |
| Three-way split with additive and inclusive tax; ledger and prepayment both net to zero  | PAY-038, INV-B6          |
| Four concurrent inbox accepts, six concurrent workers, then an outbox redelivery         | INV-B8, PAY-028          |
| Five READ COMMITTED writers racing one capture draft                                     | PAY-028 (database guard) |
| Failure injected after the commission is written: nothing survives; the retry posts once | INV-B8, atomicity        |
| Platform terms changed after the capture, before processing: version 1 applies           | PAY-038                  |
| Mandate revoked after the capture, before processing: version 1 still pays the agency    | ORG-023 (accrual half)   |
| Late, unmatched and mismatched captures post a capture only; failure/processing nothing  | INV-B5 with the ledger   |
| Unapplicable terms: confirmed, capture only, one `commission_unresolved` alert           | PAY-038                  |

In the concurrent-replay case, exactly one of the six workers applies the event. The
others report a duplicate, and the database holds one `payment_events` row, one
`payment_captured` and one `commission_accrued`, all from one source. The rollback
case confirms the capture was written inside the failed transaction before checking
that the ledger, the event table and the booking (still `pending_payment`,
`awaiting_payment`) show nothing of it.

`stays-journey.e2e-spec.ts` now reads `GET /admin/ledger-postings?bookingId=` after the
sandbox payment. Finance sees exactly the capture and a three-line commission (no
platform terms set: 3,625 to the agency at 2.5%, 141,375 to the owner).

### Slice 3 negative control

Three suites ran twice against a disposable database: `stay-postings.spec.ts` (8),
`ledger.spec.ts` (30) and `payment-inbox.spec.ts` (8). A throwaway global setup ran
the normal migration rebuild and then, for the second run only, dropped these
constraints:

```sql
ALTER TABLE ledger_postings DROP CONSTRAINT ledger_postings_idempotency_uniq;
ALTER TABLE ledger_postings DROP CONSTRAINT ledger_postings_source_effect_uniq;
ALTER TABLE payment_events DROP CONSTRAINT payment_events_once;
```

The test files were identical in both runs.

- **Intact:** 46/46 passed, exit 0.
- **Constraints dropped:** exit 1, with **4 failed and 42 passed**. A catalogue query
  on the mutated database found 0 of the 3 constraints. The failing cases:
  1. `refuses a second posting under one idempotency key (PAY-028)` (ledger)
  2. `refuses a second capture of one originating event under a different key (PAY-028)` (ledger)
  3. `posts once per key, however often or however concurrently it is asked (PAY-028)` (ledger)
  4. `posts once when the same capture draft races into the ledger from callers that are not serializable` (stay-postings)

The disposable database was then dropped. The normal test database still carries all
three constraints, checked in `pg_constraint`.

**What the control does not show.** The end-to-end replay and rollback cases still
passed with the constraints gone. Event processing has more than one layer:

- it runs at SERIALIZABLE;
- it locks the booking row before its `seen` check;
- PostgreSQL aborts the losing transaction of a race with a serialization failure,
  and the retry then finds the event already applied.

An earlier draft of the direct race test ran SERIALIZABLE and so passed without the
constraints. It now runs READ COMMITTED, so it fails without them. The record is
therefore: the uniqueness constraints are proven necessary for any caller that is not
serializable. For the webhook path they are a second guard behind isolation. They are
not its only one.

### Decisions a reviewer might make differently

- **Commission accrues at confirmation and releases the whole prepayment.** Revenue is
  recognised on confirmation, not at check-in. Refunds (slice 4) will reverse it by
  compensating posting (PAY-039).
- **Tax goes to `tax_collected`.** It is not passed to the host. Whether the platform
  or the host remits it is a legal question outside `SRS-PMTP-001` as held here.
- **Commission is on the total less tax.** The platform's rate and the agency's rate
  are both applied to that base. The host has the remainder.
- **The platform's rate comes from the seller's commercial terms.** With no terms in
  force, the rate is 0, and the posting records that.
- **An older capture still posts a capture.** It is a verified movement of money
  whatever its timestamp. If a provider reports one capture under two event ids, the
  ledger shows two captures until reconciliation (slice 6) matches the settlement
  report.

### Not done in this slice

- **Booking figures are not yet read from the ledger (PAY-056).**
  - Bookings created before this slice have no capture postings. The historical
    partial refund fixture carries a refund request, not a settlement.
  - `paid` and `refunded` switch together in the refunds slice, with a backfill that
    posts the legacy captures.
- **An unknown currency stops processing.** A verified capture in a currency absent
  from `currencies` fails the transaction. The outbox retries and then dead-letters;
  the inbox row keeps the delivery.
- **No migration.** The slice adds one contract value, `FinanceAlertKind.CommissionUnresolved`
  (`commission_unresolved`). It is additive: OpenAPI changes only in that enum, and
  the Postman collection is unchanged.

### Verification

`pnpm verify` ran directly in a clean worktree of the slice 3 commit (`b83fb1b`),
after `pnpm bootstrap` there. It exited **0**. Format, lint, typecheck and build
passed. The suites passed:

- 1,821 unit tests (61 files);
- 788 integration (38);
- 292 HTTP end-to-end (26);
- 6 realtime (2).

The main checkout's verify fails its format step only on the untracked `docs/testing/`,
which belongs to no change.

### Slice boundary handoff

- **Branch** `feat/ledger-capture-and-commission`, from main at `c1e044a`. Completes
  slice 3 of 7.
- **Outstanding**
  - INV-B8 is in progress until commission reversal on refund is proven.
  - PAY-039 is in progress. PAY-056 (ledger-backed booking figures) is not started.
  - INV-B6 still needs the mixed zero-sum run. INV-B7, INV-B9 and INV-B10 await
    their slices.
  - PAY-019 needs an operator resolution.
  - BOOK-031, BOOK-039 and BOOK-042 keep their Phase 6 wording and status.
- **Next** Slice 4: refunds.
  - A refund only against a settled capture, never more than net captured,
    idempotent on its cause, and retried with backoff (PAY-032 to PAY-035, INV-B7).
  - Commission reversal by compensating posting (PAY-039, INV-B8).
  - Switch `paid` and `refunded` to ledger reads, with a backfill of legacy captures
    (PAY-056). Remember that the historical partial refund fixture is a request, not
    a settlement.
- **Uncommitted** Nothing of this slice. The untracked `docs/testing/` is not ours.

## Slice 4a evidence, 2026-12-10

Slice 3 merged in [PR #32](https://github.com/officialjwise/property-booking-backend/pull/32)
as `c4f083f`. Post-merge CI on main was green before this branch was cut.

**Slice 4 is split in two pull requests:**

- **4a (this PR):** the refund lifecycle on the ledger, and the backfill it needs.
- **4b:** booking figures read from the ledger (PAY-056), and pending refunds shown
  apart from settled ones on the booking and the receipt (PAY-034).

Each is one reviewable slice. Both carry the handoff's slice 4 scope between them.

### What a refund does now

1. **Owed.** The cancellation or amendment that decides a refund inserts it and
   posts `refund_owed`, both in its own transaction. The posting:
   - credits `refunds_payable`;
   - debits the accounts the booking's money sits in, in proportion. For a booking
     never earned out, that is the guest prepayment. Otherwise it is tax, platform
     revenue, the agency's and the host's liabilities.

   This is how commission reverses (PAY-039): by a compensating posting, while the
   accrual stays as written. If less is held for the booking than the refund, nothing
   is posted; the refund goes to `manual_settlement_required` with a finance alert.

2. **Submitted.** `RefundSubmissionJob` runs each minute on worker nodes:
   - each due refund is claimed `FOR UPDATE SKIP LOCKED`;
   - the ledger must hold verified captures covering it and every refund already
     submitted (PAY-032);
   - it is sent through the gateway port, with the refund id as the provider's
     idempotency key;
   - an accepted refund becomes `processing`.
3. **Settled** only by the provider's verified `refund.succeeded`. It arrives
   through the same signed inbox as payments and is recorded once in
   `payment_events`, which now admits refund types. Settlement:
   - marks the refund `settled`;
   - posts `refund_settled`: a debit to `refunds_payable` and a credit to
     `provider_clearing`.

   An amount other than the one asked for settles nothing and goes to
   reconciliation. A refund outcome for no refund raises the new reason
   `unmatched_refund`.

4. **Failed** (PAY-035). A declined submission or a verified `refund.failed`
   returns the refund to `failed`:
   - the next attempt waits 1, 2, 4, 8, 16, 32 then 60 minutes;
   - after 3 failures finance gets one `refund_retrying` alert;
   - after 8, the refund goes to `manual_settlement_required` with a
     `refund_manual_settlement` alert. It stays owed in `refunds_payable`. Nothing
     is dropped or written off.

**The sandbox.** It accepts a refund at most once per refund id and writes a signed
`refund.succeeded` report, which the existing poll delivers. Tests use
`declineNextRefunds(n)` to make it refuse. No real provider and no credential are
involved.

### The migration: `RefundLifecycle1796420000000`

**Refunds table.** New columns: `attempts`, `next_attempt_at`,
`provider_reference` (unique), `failure_code`, `settled_at` and `updated_at`. New
checks:

- settled exactly when `settled_at` is set;
- due exactly while owed and not with the provider;
- a submitted refund has a provider reference.

There is also a partial index on due refunds.

**Other constraints.** `payment_events_type_valid` admits `refund.succeeded` and
`refund.failed`. `reconciliation_items_reason_valid` admits `unmatched_refund`.

**PAY-033 in the database.** The deferred constraint trigger
`refunds_within_capture` refuses a commit in which a booking's refunds exceed its
`payment_captured` debits. It first locks the booking row, so the second of two
racing refunds counts the first.

**Backfill, once:**

- every verified capture without a posting gets a `payment_captured` posting;
- every refund without one gets a `refund_owed` posting, drawn in proportion in SQL
  by the same largest-remainder rule;
- a confirmed booking from before the ledger gets a `commission_unresolved` alert.
  It has no commission accrued, and finance settles it rather than the migration
  guessing;
- a refund nothing is held for goes to manual settlement with an alert.

**The ledger caught a migration bug.** The first run of this migration on a populated
database was refused at commit by the ledger's own balance trigger: "ledger posting …
does not balance: its lines sum to 1". PostgreSQL's `sum()` over `bigint` returns
`numeric`, so the proportional division was not integer division, and the parts were
rounded on insert. The fix casts the weights and totals back to `bigint`. The
refusal rolled the whole migration back, and nothing was applied.

**Upgrade of populated databases.** Both used PostgreSQL 16 and `pnpm db:migrate`
from this branch. Each table's rows were fingerprinted (count and an md5 over every
row) before and after. Tables that the migration writes were checked by the
specific assertions in the table.

| Fixture                                                                                      | Migrations applied                  | Unchanged tables     | After                                                                                                                                                                          |
| -------------------------------------------------------------------------------------------- | ----------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A: main at `c4f083f`, the cancellation-by-tiers test (capture, commission, refund of 72,500) | 1                                   | 86 of 86, 9,057 rows | One backfilled `refund_owed`: 1,813 from the agency, 70,687 from the owner, -72,500 to refunds payable. Refund core columns identical. Ledger sums to 0, no posting imbalanced |
| B: phase 6 at `09244c7`, the same test (verified capture of 145,000, refund of 72,500)       | 3 (ledger, inbox, refund lifecycle) | 81 of 81             | One backfilled capture and one `refund_owed` from the prepayment. One `commission_unresolved` alert. Refund `requested`, due. Ledger sums to 0                                 |

### Invariant evidence

`test/integration/refunds.spec.ts` (10 tests, real PostgreSQL):

| Case                                                                                                           | Proves                    |
| -------------------------------------------------------------------------------------------------------------- | ------------------------- |
| Half refund: 7,250 from platform revenue, agency and host halves within one unit, commission posting untouched | PAY-039, INV-B6           |
| Settled only on the provider's event; provider clearing nets to the captured amount less the refund            | PAY-032, PAY-034 (ledger) |
| Four concurrent retries of one cancellation: one refund, one `refund_owed`                                     | INV-B7                    |
| `refundOwed` asked three more times at once returns the first posting                                          | INV-B8, PAY-039           |
| Five workers submit one refund at once: one submission, one provider report; four settlement replays post once | INV-B7                    |
| Three declines: backoff 1, 2, 4 minutes, not due early, one `refund_retrying` alert, then settled              | PAY-035                   |
| Declined past 8 attempts: manual settlement, both alerts, still owed in `refunds_payable`                      | PAY-035                   |
| Provider failure, then a wrong amount (reconciliation), then success; a late failure is ignored                | INV-B7, INV-B4 pattern    |
| A refund outcome for no refund: `unmatched_refund`, nothing posted                                             | INV-B5 pattern            |
| Direct over-refund, and an update past the capture, refused; exactly the capture allowed                       | PAY-033                   |
| Two transactions racing refunds that together exceed the capture: one commits                                  | PAY-033                   |

`stays-journey.e2e-spec.ts` now runs the job, the poll and the outbox after the
cancellation. It reads the booking's four postings over HTTP: capture, commission,
refund owed and refund settled.

**Bug found by the new tests.** The replay case failed at first with "the posting key
was already used for a different movement of money". `refundOwed` recomputed the
proportional draw against balances its own first posting had already moved. A replay
now returns the posting already made.

### Slice 4a negative controls

**Database guard.** `refunds.spec.ts` (10) and `bookings.spec.ts` (26) ran against a
disposable database three times. A throwaway global setup ran the normal migration
rebuild and then changed the schema as below. The test files were identical across
runs, and `pg_trigger` and `pg_proc` confirmed each mutation.

| Run                                                       | Exit | Result                  | Failing cases                                                       |
| --------------------------------------------------------- | ---- | ----------------------- | ------------------------------------------------------------------- |
| Intact                                                    | 0    | 36 passed               |                                                                     |
| `DROP TRIGGER refunds_within_capture ON refunds`          | 1    | **2 failed**, 34 passed | The race (both refunds inserted); the direct over-refund (accepted) |
| The trigger kept, its `FOR UPDATE` on the booking removed | 1    | **1 failed**, 35 passed | The race (both refunds inserted)                                    |

The race test is deterministic. Both transactions check immediately
(`SET CONSTRAINTS ALL IMMEDIATE`), and the first holds its transaction open while the
second inserts. An earlier version checked at commit and depended on timing, so it
passed even without the lock. It was rewritten rather than recorded as a control.

**Code guard.** The submission claim's `FOR UPDATE SKIP LOCKED` was removed from
`refunds.ts`, and the unchanged `refunds.spec.ts` was run. It exited 1 with **1 failed
and 9 passed**. In "refunds exactly once when five workers submit at once", 4 of the 5
workers submitted; an earlier run saw 3. The sandbox still kept one report, because it
deduplicates by refund id, as a provider's idempotency key would. The file was
restored and its clause checked present.

The disposable database was dropped. The normal test database carries the trigger
with its lock.

### Decisions a reviewer might make differently

- **Refunds are owed at the decision and settled only on the provider's word.** A
  refund the provider never confirms stays `processing`. The existing poll is the
  backstop.
- **The provider call is made inside the transaction that holds the claim.** For
  the sandbox that costs nothing. A real adapter may prefer to record the submission
  first and call after commit, relying on the provider's idempotency key.
- **A non-retryable decline goes straight to manual settlement.** It does not wait
  out the attempts.
- **The legacy backfill draws legacy refunds from current balances.** That is
  correct for one refund per booking. Two legacy refunds on one booking each draw
  against the balances before either. The ledger still balances, but the split
  between accounts can be off by the second refund's share. No such data exists
  outside development.

### Verification

`pnpm verify` ran directly in a clean worktree of the slice 4a commit (`176518b`),
after `pnpm bootstrap` there. It exited **0**. Format, lint, typecheck and build
passed. The suites passed:

- 1,823 unit tests (62 files);
- 798 integration (39);
- 292 HTTP end-to-end (26);
- 6 realtime (2).

### Slice boundary handoff

- **Branch** `feat/ledger-refunds`, from main at `c4f083f`. Completes slice 4a. Slice
  4 is split into 4a and 4b.
- **Outstanding**
  - PAY-034 is in progress until the booking view and receipt read pending and
    settled refunds apart.
  - PAY-056 is not started.
  - INV-B6 still needs the mixed zero-sum run. INV-B9 and INV-B10 await their
    slices.
  - PAY-019 needs an operator resolution. Its refund path can now use `Refunds`.
  - BOOK-031, BOOK-039 and BOOK-042 keep their Phase 6 wording and status.
- **Next** Slice 4b. Derive the booking's `paid` and `refunded` from the ledger,
  and add a pending-refund figure. Apply it to the booking view, the receipt and
  the cancellation terms. Keep the `bookings` money columns as written history;
  stop showing them. This is a contract change for the frontend.
- **Uncommitted** Nothing of this slice. The untracked `docs/testing/` is not ours.

## Slice 4b evidence, 2026-12-10

Slice 4a merged in [PR #33](https://github.com/officialjwise/property-booking-backend/pull/33)
as `05828a2`. Post-merge CI on main (run `48535496208`) was green before this branch
was cut.

### What the booking shows now

Every figure for money that has moved is summed from the ledger (PAY-056). It is
never read from the `bookings` money columns.

- **`bookingFigures`** in the ledger module sums one booking's lines in its
  currency. It returns three figures:
  - **paid:** what `provider_clearing` was debited under `payment_captured`;
  - **owed back:** what `refunds_payable` was credited under `refund_owed`;
  - **given back:** what `refunds_payable` was debited under `refund_settled`.
- **A reversal counts against the kind of posting it reverses.** A reversed capture
  lowers `paid`. A reversed settlement puts the refund back into pending.
- **Where the figures are read:**
  - **Booking view:** `payment.paid` and `payment.refunded` (settled only), and the
    new `payment.refundPending`.
  - **Receipt:** `paid` and `refunded`, and the new `refundPending`.
  - **Cancellation block:** `cancellation.refundStatus` is new (`requested`,
    `processing`, `failed`, `settled` or `manual_settlement_required`). Only
    `settled` means the money was returned (PAY-034).
  - **Cancellation terms:** the refund base is paid less every refund owed, settled
    or not, so a second refund can never draw on money a first one already took.
  - **Amendment:** what the guest has paid and not been owed back decides whether new
    dates need more money.
- **The `bookings` columns `paid_minor` and `refunded_minor` are written as before**
  and kept as written history. Nothing shows them.

### Contract change for the frontend

| Field                                                         | Before                               | Now                                                         |
| ------------------------------------------------------------- | ------------------------------------ | ----------------------------------------------------------- |
| `BookingView.payment.paid`, `BookingReceiptView.paid`         | The booking row                      | Captures on the ledger                                      |
| `BookingView.payment.refunded`, `BookingReceiptView.refunded` | Every refund decided, settled or not | Refunds the provider verified it returned                   |
| `refundPending` on both (new)                                 | n/a                                  | Refunds owed and not yet returned                           |
| `BookingCancellationView.refundStatus` (new)                  | n/a                                  | Where the cancellation's refund stands                      |
| `CancellationTermsView.paid`                                  | The booking row                      | Unchanged in shape; captured less every refund already owed |

The new fields are additive. The meaning of `refunded` narrows: a client that showed it
as "given back" was wrong for a pending refund and is now right. A client that added
`refunded` to work out what was left must now add `refundPending` as well. The PR
records this as a contract change.

### Evidence

`test/integration/booking-figures.spec.ts` runs three tests on real PostgreSQL.
Each makes the ledger say something the booking row does not.

1. **A guest cancels five days out.**
   - The view and receipt show half the total as `refundPending` and `refunded` 0.
     The cancellation reads `refundStatus: requested`. The row's `refunded_minor`
     already says half.
   - After the job submits the refund and the provider's signed settlement arrives,
     both show it as `refunded`, with nothing pending, and the status reads `settled`.
   - When finance reverses the settlement, the view shows it pending again.
2. **Finance reverses a confirmed booking's capture.**
   - The row still says paid in full.
   - The view and receipt say paid 0. The cancellation terms give a refund base and a
     refundable amount of 0.
   - An amendment to dates at the same price is refused `AMENDMENT_REQUIRES_PAYMENT`.
3. **A cheaper amendment owes one night back.**
   - The night counts against what the guest can draw on before it is settled:
     amending back to three nights is refused.
   - A cancellation then owes exactly what remains. Owed back equals paid, never more.

`stays-journey.e2e-spec.ts` checks the same over HTTP:

- the booking shows a pending refund after cancellation;
- after the settlement arrives through the inbox, the booking and the receipt both
  show the refund given back and nothing pending, and the cancellation reads
  `settled`.

### Slice 4b negative controls

Each control changed one piece of code in a copy saved beforehand, ran the unchanged
`booking-figures.spec.ts` against `pmtp_phase7_test`, and put the saved file back. The
restored diff was compared byte for byte with the one taken before the controls began,
and was identical. Intact, the spec passes 3 of 3 with exit 0.

| Control                                                           | Result                | Caught by                                                                     |
| ----------------------------------------------------------------- | --------------------- | ----------------------------------------------------------------------------- |
| Presenter shows every refund owed as `refunded`, nothing pending  | exit 1, 2 of 3 failed | Tests 1 and 3: the pending figure                                             |
| Cancellation terms read `paid_minor` and `refunded_minor` again   | exit 1, 1 of 3 failed | Test 2: the terms after the reversal                                          |
| Amendment reads `paid_minor` and `refunded_minor` again           | exit 1, 1 of 3 failed | Test 2: the amendment was accepted (the promise resolved instead of refusing) |
| `bookingFigures` ignores what a reversal reverses (`p.kind` only) | exit 1, 2 of 3 failed | Tests 1 and 2: the reversed settlement and the reversed capture               |

A booking row cannot be edited directly to fake a disagreement: the database refuses
any change to a booking that does not advance its version by exactly one. So the tests
make the disagreement on the ledger side, by reversal.

### Decisions a reviewer might make differently

- **Prices are not ledger figures.**
  - `amountDue`, the receipt's lines and its total come from the stored price
    snapshot (PAY-006), not the ledger. Before a capture the ledger knows nothing of
    what is due.
  - I read PAY-056's "every monetary figure" as every figure of money that has moved.
- **Late or mismatched captures show as paid.**
  - A capture verified for a booking whose hold had lapsed now shows on that booking
    as paid. The row said 0.
  - The money is held, and reconciliation decides its fate. The booking still says it
    is not confirmed, and the refund base stays 0 until the payment is verified as
    the booking's.
- **Legacy refunds show as pending.**
  - The 4a backfill posted `refund_owed` for refunds recorded before phase 7, and no
    settlement: the historical partial refund fixture is a request, not a settlement.
  - Such a booking now reads `refunded` 0 and `refundPending` the amount, until
    finance settles it.
  - A legacy refund in `manual_settlement_required` with nothing held (4a, "not
    held") has no `refund_owed` posting. It shows neither as pending nor as
    refunded, though the cancellation still shows its amount and status. Slice 6's
    operator resolution posts it when finance settles.
  - This was not re-run against an upgraded database. The slice has no migration, and
    the 4a upgrade evidence above shows the postings these figures are read from.
- **PAY-056 stays in progress.** The booking surfaces read the ledger. Payout
  statements (slice 5) must too, and are not built yet.

### Not done in this slice

- No migration. The `bookings` money columns are still written; dropping or renaming
  them is a later decision, and forward-only.
- Search and quotes are untouched: they show prices, not money moved.

### Verification

`pnpm verify` ran directly in a clean worktree of the slice 4b commit (`8c37aa1`),
after `pnpm bootstrap` there. It exited **0**. Format, lint, typecheck and build
passed. The suites passed:

- 1,823 unit tests (62 files);
- 801 integration (40);
- 292 HTTP end-to-end (26);
- 6 realtime (2).

CI on the pull request passed all five checks before merging.

### Slice boundary handoff

- **Branch** `feat/ledger-booking-figures`, from main at `05828a2`. Completes slice 4
  (4a and 4b).
- **Outstanding**
  - PAY-056 is in progress until payout statements read the ledger (slice 5).
  - INV-B6 still needs the mixed zero-sum run. INV-B9 and INV-B10 await their
    slices.
  - PAY-019 needs an operator resolution. That resolution must also post a legacy
    "not held" refund when finance settles it.
  - BOOK-031, BOOK-039 and BOOK-042 keep their Phase 6 wording and status.
- **Next** Slice 5: payouts.
  - Two distinct approvers, never the creator, with step-up authentication and an
    audit record (PAY-044, PAY-045).
  - Withholding grounds (PAY-046).
  - Beneficiary changes suspend payouts (PAY-049).
  - Execution retried without double disbursement, and separation of payouts
    (INV-B9).
  - Supplier statements from the ledger (PAY-056).
  - A refund after a payout must not overdraw a supplier's liability silently: decide
    whether a clawback posts a negative balance or is withheld from the next payout.
- **Uncommitted** Nothing of this slice. The untracked `docs/testing/` is not ours.

## Slice 5a evidence, 2026-12-10

Slice 4b merged in [PR #34](https://github.com/officialjwise/property-booking-backend/pull/34)
as `4ebc7f4`. Post-merge CI on main (run `48546325512`) was green before this branch
was cut.

**Slice 5 is split in three pull requests**, each one reviewable slice:

- **5a (this PR):** where an organization's payouts go, and the verification they
  wait on (PAY-049).
- **5b:** payouts:
  - two distinct approvers who are never the creator, with step-up authentication
    and an audit record (PAY-044, PAY-045, INV-B9);
  - withholding grounds (PAY-046);
  - execution that cannot disburse twice;
  - the payout postings.
- **5c:** supplier statements from the ledger (PAY-056), and what a refund after a
  payout does to the supplier's balance.

### What an organization's payout details are now

- **A new module, `payouts`, and a new table, `payout_beneficiaries`.** Each change
  of details is a new version. The previous version is kept, superseded, and the
  database refuses to rewrite or delete one.
  - The trigger `payout_beneficiaries_history` allows a version to change only from
    current to superseded, once.
  - The unique index `payout_beneficiaries_one_current` allows one current version
    per organization.
  - `payout_beneficiaries_version_uniq` makes each version number unique within its
    organization.
- **The account number is never stored.** It goes to the payment provider through a
  new port method, `PaymentGateway.registerBeneficiary`, keyed by the beneficiary's
  id. The table keeps the provider's reference and the last four digits. A check
  constraint holds `account_ending` to exactly four digits. The sandbox derives its
  reference from the id alone and keeps nothing.
- **Changing the details** (`PUT /organizations/{id}/payout-beneficiary`):
  - only an administrator, in person (not impersonated), freshly re-authenticated
    (`payout_beneficiary.set` joins `STEP_UP_ACTIONS`, as ACC-029 names it), under an
    `Idempotency-Key`;
  - the change runs under the organization's row lock, and the actor's memberships
    are read again under it;
  - every payout verification approval in force for the organization ends
    (`ApprovalEnder`), with the reason;
  - every administrator is emailed (`organization.payout_details_changed`, through the
    outbox and the identity email handler), whoever made the change. That is the out
    of band notice: a change from a stolen session reaches the other administrators'
    inboxes;
  - the change is audited (`payout_beneficiary.changed`) with the version, the
    previous version, the last four digits and how many approvals ended.
- **Reading the details** (`GET`): the organization's administrators and finance
  members, and platform finance staff. Anyone outside the organization gets `404`.
- **Payouts are suspended** (`payoutsSuspended`, and `PayoutBeneficiaries.standing`
  for 5b) until a payout verification is approved whose evidence was submitted after
  the details were set.
  - That rule is a new query, `VerificationQueries.isVerifiedSince`.
  - A case submitted before a change and approved after it does not count: its
    officer examined evidence of the old details.

### Evidence

`test/integration/payout-beneficiaries.spec.ts` runs five tests on real PostgreSQL:

1. **Only the last four digits and the provider's reference are kept.** The full
   number appears nowhere: not in `payout_beneficiaries`, `audit_events` or
   `outbox_events` (each searched as text after delivery), and not in the view.
2. **Payouts stay suspended until the right verification.**
   - An approval from before any details were set does not count.
   - A case submitted before a change and approved after it does not count.
   - A case submitted after the change does.
   - A further change supersedes the old version, ends every approval in force (2),
     and emails both administrators (four emails each, one per change). The finance
     member and the agent get none.
   - The audit metadata names versions 4 and 3.
3. **Only an administrator may change the details.**
   - An agent and a finance member are refused `FORBIDDEN`, and an outsider gets
     `NOT_FOUND`. Nothing reaches the table.
   - The finance member may read.
   - Six minutes after sign-in, the administrator is refused `STEP_UP_REQUIRED`.
4. **Four concurrent changes** leave versions 1 to 4, exactly one of them current,
   and all four requests succeed.
5. **The database refuses** to change the last four digits, to revive a superseded
   version, to change a provider reference, or to delete a version.

`test/e2e/payouts.e2e-spec.ts` covers the same over HTTP:

- a missing `Idempotency-Key` is refused;
- a replay returns the same body and makes no second version;
- `422` for a non-digit or short account number, an unknown method, and an unknown
  `cardNumber` field;
- `403` for an agent and `404` for an outsider;
- `STEP_UP_REQUIRED` after six minutes, with nothing written.

`payout.policies.spec.ts` checks every cell of the two actions for eight kinds of
caller, the concealment, the step-up and the impersonation refusal.
`tenant-scoping-tables.spec.ts` now proves `payout_beneficiaries` like every other
organization-owned table (218 tests).

### Slice 5a negative controls

Each control ran the unchanged `payout-beneficiaries.spec.ts` against a disposable
database, `pmtp_phase7_negctl`, after a throwaway global setup removed the guard
named. Each removal was confirmed in `pg_trigger` and `pg_indexes`. Code controls
changed one file in a copy saved beforehand and put it back. The diff was compared
byte for byte with the one taken before, and was identical. Intact: 5 of 5, exit 0.

| Control                                                   | Result                                                               |
| --------------------------------------------------------- | -------------------------------------------------------------------- |
| History trigger dropped                                   | exit 1, 1 of 5 failed: the rewrite and delete test                   |
| One-current index dropped                                 | exit 0, 5 of 5: the organization lock serialises the changes         |
| Organization lock removed (code)                          | exit 1, 1 of 5: concurrent changes refused on the version uniqueness |
| Index dropped and lock removed                            | exit 1, 1 of 5: as above                                             |
| Index, version uniqueness and lock all removed            | exit 1, 1 of 5: **3 versions current at once**                       |
| `isVerifiedSince` ignores when the evidence was submitted | exit 1, 1 of 5: the stale case counted as verified                   |
| Approvals not ended on a change                           | exit 1, 1 of 5: the approvals stayed `approved`                      |

Two results are layered rather than single guards:

- **Concurrent changes.** The lock, the version uniqueness and the one-current
  index each stand in the way. Only with all three gone did two versions (here
  three) end up current together.
- **Ended approvals.** With the approvals left in force, payouts still stayed
  suspended, because the evidence-date rule alone refused them. The test caught the
  missing end at its status assertion.

### Upgrade of a populated database

The fixture was main at `4ebc7f4`, with `tenant-scoping-tables.spec.ts` run against
`pmtp_upgrade5a`. That spec seeds every organization-owned table for three
organizations: 91 tables, 9,136 rows. `pnpm db:migrate` from this branch applied
`PayoutBeneficiaries1796430000000` and nothing else.

- All 91 existing tables were identical by row count and an md5 over every row.
- `payout_beneficiaries` was created empty, with its trigger and all five indexes.
- The database was dropped afterwards.

### Decisions a reviewer might make differently

- **Who changes the details.** Only an organization administrator. Platform finance
  staff read and never change them: the organization says where its money goes. An
  organization's finance member reads but does not change them.
- **What counts as re-verification.**
  - The existing `payout_beneficiary` verification subject is the organization
    itself, as phase 2 registered it, not each version.
  - I kept that, and made a version's verification "an approval in force whose
    evidence was submitted after the version was set". An approval in force alone is
    not enough.
- **Out of band means email to every administrator,** not an in-app notice: the
  person who made the change is in the app. MSG-012 to MSG-020 (slice 7) may route it
  through a notification service later.
- **The account number is checked only for shape** (6 to 34 digits). A real provider
  would validate it against the institution when registering; the sandbox does not.

### Not done in this slice

- No payout exists yet, so "suspends payouts" is shown by the standing that 5b will
  check, not yet by a payout refused. PAY-049 stays in progress until 5b proves it.

### Verification

**The first run failed.** `pnpm verify` on the first slice 5a commit (`4f9e69a`)
exited **1**, and so did CI's end-to-end job. The cause was NFR-026's route census in
`organization-authorization.e2e-spec.ts`, which requires a cross-organization case
for every identifier-bearing organization route. The two new routes had none.
`a3318a0` adds them: the victim has payout details, and a rival administrator gets
`404` on both `GET` and `PUT`.

`pnpm verify` then ran directly in a clean worktree of `a3318a0`, after
`pnpm bootstrap` there. It exited **0**. Format, lint, typecheck and build passed.
The suites passed:

- 1,842 unit tests (63 files);
- 810 integration (41);
- 296 HTTP end-to-end (27);
- 6 realtime (2).

CI on the pull request passed all five checks.

### Slice boundary handoff

- **Branch** `feat/payouts-beneficiaries`, from main at `4ebc7f4`. Completes slice 5a.
- **Outstanding**
  - PAY-049 is in progress until 5b refuses a payout while suspended.
  - PAY-056 is in progress until statements read the ledger (5c).
  - INV-B6 still needs the mixed zero-sum run. INV-B9 and INV-B10 await their
    slices.
  - PAY-019 needs an operator resolution.
  - BOOK-031, BOOK-039 and BOOK-042 keep their Phase 6 wording and status.
- **Next** Slice 5b: payouts.
  - A `payouts` table with its approvals. A database trigger refuses an approval by
    the creator or a second one by the same person, and a payout cannot become
    approved without two distinct approvers (INV-B9, PAY-044). `payout.approve`
    joins `STEP_UP_ACTIONS`, and each approval is audited (`payout.approved`,
    PAY-045).
  - A deferred trigger refuses open payouts beyond the supplier's
    `supplier_liability` balance, with the organization row locked.
  - Execution by job, claiming with `SKIP LOCKED`, keyed by the payout id at the
    provider. Withholding is re-checked at execution, on these grounds:
    - suspended organization;
    - payout details unverified (`PayoutBeneficiaries.standing`);
    - open moderation flags or a pending appeal;
    - unresolved reconciliation items;
    - open disputes, which wait for slice 6.
  - Postings:
    - `payout_initiated` debits `supplier_liability` and credits
      `payouts_in_transit`;
    - a provider `payout.succeeded` posts `payout_settled` (debit
      `payouts_in_transit`, credit `provider_clearing`);
    - `payout.failed` posts `payout_returned`.
  - Provider payout events reach the payouts module through a handler registry in
    the payments module, since bookings must not import payouts.
- **Uncommitted** Nothing of this slice. The untracked `docs/testing/` is not ours.

## Change of direction: free reservations and listing fees (2026-12-10)

### What changed

Partway through slice 5b, the product owner said the platform does not take payment for
stays:

- **Free reservations:** guests reserve for free and settle with the owner or agency off
  the platform.
- **Listing fees:** the platform earns a fee that owners and agencies pay per listing,
  set by its administrators.

This prompt assumed the opposite: a merchant of record that collects for stays, keeps a
commission and pays suppliers out. Nothing in the repository could have caught the
mismatch, because `SRS-PMTP-001` is not in it. The decision is recorded in
[ADR-0010](../../architecture/adr/ADR-0010-free-reservations-and-listing-fees.md).
Phase 7 continues from
[`phase-07-listing-fees.md`](../../prompts/phase-07-listing-fees.md).

### The product owner's choices

- **The guest-payment code is switched off, not deleted.** Slice 2 puts it behind
  `FEATURE_GUEST_PAYMENTS`, which is off everywhere.
- **Fees are charged per listing per period:** monthly, in advance, with no part-month
  charges.
- **A listing cannot publish until its fee is paid.** It is withdrawn when an unpaid
  period ends.
- **The organization that listed a stay confirms a reservation,** within 24 hours.

### What happens to the work of this phase

| Slices | What                                          | Now                                                                                             |
| ------ | --------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 1, 2   | Boundaries, the ledger, the port and webhooks | Kept, and used for fee payments                                                                 |
| 3      | Captures posted, commission accrued           | Capture posting kept for fees; commission withdrawn (PAY-038, PAY-039, INV-B8)                  |
| 4a, 4b | Guest refunds, ledger-derived booking money   | Withdrawn (PAY-032 to PAY-035, INV-B7); `bookingFigures` stays for the dormant path             |
| 5a     | Payout details                                | Withdrawn (PAY-049); kept, and closed to callers from slice 2                                   |
| 5b     | Payouts                                       | Built and tested on `feat/payouts-approval-execution` (`e616c80`), not pushed, not to be merged |

### Slice 5b at the point it stopped

Built before the instruction arrived, so the next reader knows what exists and need not
rebuild it if payouts ever return:

- migration `1796440000000-Payouts`;
- the payouts module (create, approve, cancel, execute, provider events);
- sandbox payout reports.

At that commit the tests passed:

- 19 integration tests (`payouts.spec.ts`);
- the tenant-scoping proof, 222 tests;
- the full e2e suite, 298 tests in 27 files;
- 1,876 unit tests.

`pnpm verify` was never run on it, no negative controls were recorded, and the migration
never shipped. Nothing of it reached `main`.

### Rows reconciled

The traceability matrix marks the guest-money rows `withdrawn`, each with its reason:

- BOOK-019, BOOK-020, BOOK-028, BOOK-029, BOOK-031, BOOK-037, BOOK-040 to BOOK-042;
- PAY-001, PAY-013, PAY-019, PAY-032 to PAY-035, PAY-038, PAY-039, PAY-044 to PAY-046,
  PAY-049;
- INV-B5, INV-B7, INV-B8, INV-B9.

Rows marked `verified` before withdrawal keep their evidence, because their tests still
run against the dormant code. The new rows FEE-001 to FEE-013, BOOK-043 to BOOK-046,
INV-B10 to INV-B12 and INV-D8 are `[DERIVED]` from ADR-0010.

How the three settlements this prompt asked for resolve:

- **BOOK-031:** withdrawn. No difference is settled, because nothing was paid. Repricing
  stays, under BOOK-030.
- **BOOK-039:** stays in progress and moves to slice 2 with the reservation lifecycle.
- **BOOK-042:** withdrawn. Reconciliation now concerns fee payments.

PAY-019 is withdrawn too.

### Slice boundary handoff

- **Branch:** `chore/docs-listing-fee-model`, from main at `750035d`. Documents only.
- **Next:** slice 2 of `phase-07-listing-fees.md`, free reservations confirmed by the
  listing organization, with guest payment moved behind `FEATURE_GUEST_PAYMENTS`.
- **Open questions** for the product owner (ADR-0010 sets the defaults):
  - tax on fees;
  - a refund when moderation withdraws a listing mid-period;
  - whether a fee change touches a period already paid;
  - how phase 8's subscriptions (ADS-020 to ADS-024) relate to per-listing fees.
- **Uncommitted:** nothing. The untracked `docs/testing/` is not ours. The local branch
  `feat/payouts-approval-execution` holds slice 5b and is not pushed.

## Listing-fees slice 2 evidence: free reservations, 2026-12-11

Prompt: [`phase-07-listing-fees.md`](../../prompts/phase-07-listing-fees.md), slice 2.
Requirements: BOOK-043 to BOOK-046 (new, `[DERIVED]` from ADR-0010), and BOOK-039,
carried here from phase 6. Invariants: INV-A1 to INV-A7, re-proven on the new
lifecycle rather than assumed to carry over.

### What a booking is now

- **A request.** A booking made from a hold charges nothing. Its status is
  `requested`, its payment state `not_taken`, and its way of paying
  (`collection`) is `off_platform`. In the same transaction, the hold's allocation
  becomes the request's (`held` to `booked`) and the hold is converted. The nights are
  never unclaimed (BOOK-021, BOOK-043).
- **An answer.** The organization that listed the stay answers through
  `POST /bookings/{bookingId}/decisions` (`Idempotency-Key`, `expectedVersion`), by an
  administrator or agent of its front desk (`booking.respond`):
  - accepting confirms the stay;
  - declining needs a reason and releases the nights in the same transaction.

  Each answer is one version, with its own event, audit record and notice (BOOK-044).

- **A deadline.** `respondBy` is the request time plus `RESERVATION_RESPONSE_HOURS`
  (default 24, at most 168). A request unanswered by then expires and its nights are
  released, by whichever comes first (BOOK-045):
  - the sweeper, `ReservationExpiryJob`, every 15 seconds, recorded in `job_runs` as
    `stay-reservation-expiry`;
  - the next quote, hold or channel entry that wants the nights (`LapsedClaims`).

  An answer after the deadline confirms nothing. It ends the request itself, commits
  that, and answers `410 RESERVATION_EXPIRED`.

- **Notices.** All go through the outbox, in the transaction that made the change
  (BOOK-046):
  - the listing organization's front desk is told of each request it must answer;
  - the guest is told of acceptance, of a decline with its reason, and of expiry.
- **Cancellation.** The captured policy is still shown. The platform computes and
  records no refund: the terms carry `refundableMinor: 0` and say that any refund is
  between the guest and the host, under the policy shown.
  - The guest may withdraw a request, and the platform may end one.
  - The listing organization declines a request rather than cancelling it.
  - An accepted reservation cancels as a confirmed stay does, with no money.
- **Guest payment** is behind `FEATURE_GUEST_PAYMENTS`.
  - It is off everywhere, and production refuses to start with it on.
  - With it off, the sandbox checkout and the payout details endpoints answer
    `403 FEATURE_DISABLED`.
  - The dormant specs turn it on for themselves only, through the boot option
    `{ guestPayments: true }`, never through the environment.

### Contract change for the frontend

- `BookingStatus` gains `requested`, `declined` and `expired`.
- `BookingEventType` gains `accepted`, `declined` and `expired`.
- `BookingView.payment.collection` is `platform` or `off_platform`.
- `BookingView.reservation` is `{ respondBy, decidedAt, declineReason }`, or `null` on a
  booking that was paid for.
- `CreateReservationDecisionRequest` and `ReservationDecision` are new.
- `ErrorCode.RESERVATION_EXPIRED` answers `410`.
- `POST /bookings` now answers with a request and no provider reference.

OpenAPI and Postman are regenerated.

### The migration: `FreeReservations1796450000000`

Hand-written and forward-only. Existing bookings keep their states.

- **New columns on `bookings`:** `collection`, `respond_by`, `decided_at`,
  `decided_by_user_id` (foreign key, indexed) and `decision_reason`. Also a partial
  index on `respond_by` for requests that are due.
- **New checks:**
  - `bookings_collection_states`: `requested`, `declined` and `expired` only off the
    platform; `pending_payment` only on it;
  - `bookings_off_platform_takes_no_money`;
  - `bookings_respond_by_when_off_platform`;
  - `bookings_decision_consistent`;
  - `bookings_decision_reason_bounded`.
- **`bookings_confirmed_is_paid`** now allows an off-platform confirmation.
- **`pmtp_bookings_guard`:**
  - a booking starts either `pending_payment` on the platform or `requested` off it;
  - its way of paying and its deadline never change;
  - `declined` and `expired` are final;
  - a request moves only to confirmed, declined, expired, or cancelled by the guest or
    the platform.
- **`bookings_no_overlap_excl`** now reads
  `WHERE (exclusive AND status IN ('requested', 'confirmed', 'in_stay'))`. ADR-0002
  carries a dated note on it, with its status unchanged.

**Fresh database:** the integration and e2e global setup rebuild the schema from every
migration on each run.

**Populated database:** a temporary spec, deleted after the run and not committed,
did the following:

1. made four bookings through the guest-payment path, one in each phase 6 state;
2. reverted this migration;
3. checked the rows;
4. applied the migration again;
5. compared the rows.

```
BEFORE ["pending_payment","confirmed","cancelled_by_guest","cancelled_by_host"]
DOWN: new columns left 0
UP: applied [ 'FreeReservations1796450000000' ]
UP: new columns [{"collection":"platform","respond_by":null,"decided_at":null,"decided_by_user_id":null,"decision_reason":null,"n":4}]
✓ keeps every existing booking as it was, down and up again
```

### INV-A, re-proven on the new lifecycle

Phase 6 proved INV-A1 to INV-A7 against bookings that waited for a payment. In that
lifecycle the nights belonged to the hold, and a verified payment confirmed the
booking. A free reservation is a different lifecycle:

- the booking itself holds the nights, as `requested`;
- it holds them for up to 24 hours while a host decides;
- it has an expiry path of its own.

So the proofs were run again against this lifecycle, to phase 6's standard, in
`test/integration/reservation-inventory.spec.ts`, with guest payments off:

- real transactions on PostgreSQL at the same moment, through the use-cases;
- raw connections at a barrier;
- forced interleavings seen in `pg_stat_activity`;
- a mutation run with the database guards dropped.

| Item   | What is proven on requests                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| INV-A1 | Eight guests race the whole request path (quote, hold, book) for the last nights: exactly one is requested, seven refused `UNIT_UNAVAILABLE`. Eight guests racing for nights a request holds, over every kind of overlap, are all refused, at once and again one second before its deadline. An accepted request keeps its nights past the deadline it no longer has, against six racers and a concurrent sweeper                                          |
| INV-A2 | Five rounds of six guests racing the request path over overlapping windows, each acceptance sent twice at once. After every round: no two overlapping requests or confirmations; each twin answer `STALE_VERSION`; every live booking has exactly one live allocation and every count agrees                                                                                                                                                               |
| Layers | A raw allocation over a request is refused by the counted decrement and, with the counts made wrong, by `inventory_allocations_no_overlap`. Two overlapping requests inserted raw at a barrier, with no allocation behind them: one lands, the other refused by `bookings_no_overlap_excl`. Forced interleaving on two requests: the second, its own check clear, is seen waiting on the first; refused at the first's commit, accepted after its rollback |
| INV-A3 | Twelve guests request a pool of three: exactly three win. A day later, with the sweeper never run, exactly three of twelve more win, and the first three are expired                                                                                                                                                                                                                                                                                       |
| INV-A5 | See below                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| INV-A7 | A channel and five guests race for a lapsed request's nights: exactly one wins, the sweeper never run. A claimant that loses all ten attempts is refused `UNIT_UNAVAILABLE`, never `40001` (`lost-race-refusals.md`, 2026-12-18)                                                                                                                                                                                                                           |

**The 24-hour expiry is held to INV-A5's standard.** Phase 6 proved that an expired
hold's nights go to exactly one of six racing guests with the sweeper never running.
For requests, every one of these tests asserts `job_runs` holds no
`stay-reservation-expiry` run unless the test started one:

- **Exactly one wins.** A request lapsed at 24 hours: six guests race for its nights,
  exactly one wins, the request is expired, and the sweeper has never run.
- **The request ends once.** Six guests, two sweeper runs, a late acceptance and a late
  decline all find the same lapsed request at once. Exactly one guest wins. The request
  is expired once: one `expired` event, one system audit record, one notice to the
  guest. Each late answer is refused as expired if it ended the request itself, or as
  stale if someone else ended it first. Neither confirms or declines anything.
- **At the deadline**, the host's acceptance races five guests. The acceptance is always
  refused and exactly one guest wins.
- **One second before**, the same race gives the nights to the acceptance and to no
  guest.

The sweeper itself, with nothing racing, expires a request at its deadline and not a
second before (`reservations.spec.ts`).

**The mutation run.** A temporary copy of the spec dropped the three database guards
before running. It was deleted after the run and nothing of it is committed. The guards
were the allocation trigger with its counted decrement, `inventory_allocations_no_overlap`
and `bookings_no_overlap_excl`.

```
× gives the last nights to exactly one of eight guests racing the whole request path
× refuses every guest racing for nights a request holds, up to the last second before its deadline
× keeps an accepted request’s nights past the deadline it no longer has
× never holds or confirms two overlapping stays over five rounds of six guests and a doubled answer
× by the counted decrement and by inventory_allocations_no_overlap: no allocation can be written over a request
× by bookings_no_overlap_excl alone: of two overlapping requests written at a barrier, one lands
× by bookings_no_overlap_excl alone: a request checked and found clear is refused at the other’s commit
    Error: backend 9465 never waited on the first writer
× by bookings_no_overlap_excl alone: the same request is accepted when the other rolls back
    Error: backend 9484 never waited on the first writer
× lets exactly n of twelve guests request the same nights, and exactly n more once those lapse
× gives a lapsed request’s nights to exactly one of six racing guests, the sweeper never having run
× ends a lapsed request once, however many racing guests, sweepers and late answers find it
× at the deadline, gives the nights to one racing guest and never to the host’s late acceptance
× one second before the deadline, gives the nights to the host’s acceptance and to no racing guest
× lets a channel and direct guests race for a lapsed request’s nights, and gives them to exactly one
Tests  14 failed (14)
```

Every test failed. The races failed because more than one guest won: eight of eight,
twelve of twelve. The interleavings failed because nothing in the database made the
second writer wait.

### Recorded output

`reservation-inventory.spec.ts` run five times in a row, then `stay-inventory.spec.ts`
with guest payments on:

```
run 1:  Tests 14 passed (14)  Duration 53.52s
run 2:  Tests 14 passed (14)  Duration 63.89s
run 3:  Tests 14 passed (14)  Duration 57.63s
run 4:  Tests 14 passed (14)  Duration 71.07s
run 5:  Tests 14 passed (14)  Duration 53.24s
stay-inventory (guest payments on):  Tests 26 passed (26)  Duration 72.98s
```

### What the existing INV-A tests prove now, and what they no longer prove

`stay-inventory.spec.ts` is unchanged in every assertion. It now boots with guest
payments on, because much of it books and pays, and with guest payments off a booking
is a request. Read its green run as follows.

**Still on the live path.** These race holds, raw allocations or channel entries, which
the new lifecycle uses unchanged:

- INV-A1, all four tests;
- the barrier and interleaving tests on allocations;
- INV-A3's first, raw and RATE-017 tests;
- INV-A5's second test;
- INV-A7.

**Now on the dormant guest-payment path only.** They still pass, and they still prove
that path. They no longer prove anything about a free reservation:

- **INV-A2's confirmation loop, its barrier, and the two interleavings on
  confirmations.** They race `pending_payment` bookings to confirmation by payment. On
  the new lifecycle there is no confirmation race: the overlap is refused at the
  request. That is proven separately, above.
- **INV-A3's staggered test.** It pays through the sandbox.
- **INV-A4, both tests.** A late payment against a lapsed hold. On the new lifecycle a
  hold is converted when the guest books, so no booking waits on a hold. The successor
  property is proven in `reservations.spec.ts` "confirms nothing after the deadline" and
  in the INV-A5 tests above: a request past its deadline releases its nights, and a late
  answer does not revive it.
- **INV-A5's first test.** A booking waiting on a lapsed hold, cancelled by the platform
  when the hold is ended.
- **INV-A6, all three tests.** A free reservation is never amended (BOOK-030 refuses it),
  so INV-A6 is proven on the dormant path only, the only path that amends. Should
  amendment of free reservations be built, INV-A6 must be proven again on it. CR-001
  allowed it, and the CR-001 follow-up at the end of this file proves INV-A6 on it.
- **INV-B1 and INV-B5.** These are money. INV-B5 is already withdrawn.

### Existing tests changed

No assertion was loosened and no case deleted.

- **`bookings.spec.ts`, "holds and books nothing while payments are switched off".**
  This asserted that a hold and a booking were refused `FEATURE_DISABLED` with
  `FEATURE_PAYMENTS` off. ADR-0010 reverses that: a hold and a booking no longer take
  money, so with payments off a hold is taken and the booking is a free request. The
  test is rewritten to assert exactly that: a requested booking, `not_taken`, no
  payment intent. The refusal that remains, of the sandbox checkout, is asserted in
  `reservations.spec.ts` and `reservations.e2e-spec.ts`.
- **`rates.spec.ts`.** Two tests used a paid stay only to occupy nights (RATE-007 and
  RATE-008, RATE-018 and RATE-024). They now use an accepted free reservation, the live
  lifecycle. Their assertions are unchanged.
- **The dormant specs boot with `{ guestPayments: true }`:**
  - `bookings.spec.ts`, `stay-inventory.spec.ts`, `booking-figures.spec.ts`,
    `stay-postings.spec.ts`, `refunds.spec.ts`, `payment-inbox.spec.ts` and
    `payout-beneficiaries.spec.ts`;
  - in e2e, `stays-journey`, `stays-authorization`, `payouts` and
    `organization-authorization`, through `bootHttp({ guestPayments: true })`.

  Nothing else in them changed.

- **`stays-authorization.e2e-spec.ts`** gains the case for the new route, because its
  inventory comes from OpenAPI.

### Decisions a reviewer might make differently

Each is reversible. None is in the prompt, which was silent on each.

- **The hold converts when the guest books.** Its allocation becomes the request's at
  once, so a request holds nights in all three layers. The alternative, a hold living
  24 hours, would have made hold expiry and request expiry one mechanism, but a hold
  belongs to a guest's checkout and a request does not.
- **`requested` is inside `bookings_no_overlap_excl`.** Without it, the bookings layer
  would not hold a request's nights, and only the allocation layers would.
- **No database check on the deadline.** The application clock is a fixed clock in
  tests, and the database's `now()` is not. Expiry is enforced where the clock is: in
  the use-cases and the sweeper, under the booking's row lock.
- **Acceptance re-checks the restrictions (RATE-030).** A restriction changed since the
  request refuses the acceptance and leaves the request for the organization to
  decline.
- **Who may answer.** Only the listing organization's front desk: its administrators
  and agents. The host organization, the guest and platform staff cannot answer. The
  guest may withdraw a request; a platform administrator may end one; the listing
  organization must decline rather than cancel.
- **Amending a free reservation is refused.** The guest cancels and requests the new
  dates instead.
- **The organization is told of each request,** not only the guest of each outcome.
- **A reservation with a zero total is allowed,** since nothing is charged.
- **BOOK-039 is settled as reconstructed.** A guest cannot cancel a stay that is over,
  on either lifecycle. The doubt came from the superseded payments prompt pairing it
  with refunds, and guest refunds are withdrawn.

### Not done in this slice

- No staff screen lists requests near their deadline; the sweeper is the only
  reporter.
- `GET /bookings/{bookingId}/receipt` was not changed for free reservations, and no
  test reads one for a request.
- The fee slices (FEE-001 onwards) follow.

### Verification

`pnpm verify` ran in a clean worktree after `pnpm bootstrap`, with its exit code read
directly:

- **First run (`9275734`): exit 1.** `tenant-scoping-tables.spec.ts` writes a booking row
  directly, and its fixture predated the `collection` column (`null value in column
"collection"`). The fixture now states the dormant shape (`platform`, no deadline).
  Nothing about the proof changed.
- **Second run (`5b93a2d`): exit 0.**

```
unit         Test Files 63 passed (63)   Tests 1856 passed (1856)
integration  Test Files 43 passed (43)   Tests 844 passed (844)
e2e          Test Files 28 passed (28)   Tests 302 passed (302)
realtime     Test Files 2 passed (2)     Tests 6 passed (6)
```

### Slice boundary handoff

- **Branch:** `feat/bookings-free-reservations`, from main at `4f04719`. One pull
  request. It carries the migration `FreeReservations1796450000000`, a contract change
  (new booking states, `payment.collection`, `reservation`, the decisions route,
  `RESERVATION_EXPIRED`) and an ADR-0002 note on its predicate, with its status
  unchanged. It adds notes to the INV-A evidence rows, with every status unchanged.
- **Next:** slice 3 of `phase-07-listing-fees.md`, the fee schedule.
- **Watch for:** a free reservation is never amended, so INV-A6 has no proof on the
  live lifecycle. If amendment of reservations is ever built, prove INV-A6 again on it.
  Done: see the CR-001 follow-up at the end of this file.
- **Uncommitted:** nothing. The untracked `docs/testing/` is not ours. The local branch
  `feat/payouts-approval-execution` holds slice 5b and is not pushed.

## Listing-fees slice 3 evidence: the fee schedule, invoices and paid periods, 2026-12-13

Prompt: [`phase-07-listing-fees.md`](../../prompts/phase-07-listing-fees.md), slice 3, and
the core of slice 4. Requirements: FEE-001 to FEE-009, FEE-014 and FEE-016 (`verified`),
FEE-013 (`in-progress`). Invariants: INV-B10, INV-B11 and INV-B12. ADR-0010's four
settled answers govern it.

### Scope: why this pull request carries part of slice 4

The prompt and the matrix put INV-B11 and INV-B12 in slice 4, because both are about
invoices. INV-B11 cannot be proven without an invoice for a fee change to leave alone,
and INV-B12 is about paying one. So this slice carries the schedule (slice 3) and the
core of slice 4:

- issuing an invoice;
- applying a verified provider event to it, through the sandbox;
- one paid period per paid invoice;
- the ledger posting and the receipt.

Left to slices 4 to 6, and recorded as open below: the finance queue for a fee payment
that goes to reconciliation (PAY-020), fee notifications (MSG), reconciliation runs,
and FEE-010 to FEE-013 and FEE-015.

### What a listing fee is now

- **The schedule.** A platform administrator, freshly re-authenticated and not
  impersonating anyone, adds a fee with `POST /admin/listing-fees` under an
  `Idempotency-Key`. Each fee is for one intent and one currency, takes effect from an
  instant that is not in the past, and carries a reason. A fee is never changed or
  deleted: a change is a new row (FEE-001, FEE-002). `GET /listing-fees` is public. It
  shows the fees in force and those scheduled, with `?history=true` for those superseded,
  and never who set a fee or why (FEE-003).
- **Tax.** Each fee records its tax treatment, which is only `none` today. An invoice
  stores the fee, the tax (written as `0`, never left empty) and the total as three
  figures. The database checks the total is the fee plus the tax, and that the tax is
  zero under `none`. A receipt renders a tax line only for a non-zero tax. A future tax is
  a new treatment value and a new line, and no issued invoice is ever reinterpreted
  (FEE-014, ADR-0010 answer 1).
- **An invoice.** `POST /listings/{listingId}/fee-invoices` with an empty body and an
  `Idempotency-Key`. It is for an administrator, agent or finance member of the listing
  organization. Its terms:
  - the period is one calendar month in the property's IANA zone, clamped at a month's
    end. It starts today, or when the last paid period ends while that period runs;
  - the fee is the schedule's entry in force at the instant of issue, for the listing's
    intent and the currency its price is in. Any field in the body is refused with 422
    (FEE-004, INV-B11);
  - a repeat with the same key returns the same invoice (FEE-005). A second request for
    the same period answers `409 LISTING_FEE_INVOICE_OPEN`;
  - once an unpaid invoice's period has begun, the next request voids it and issues a
    fresh one, at the fee then in force. A void invoice is never revived;
  - a listing let, sold or archived is not invoiced. Nor is one paid more than a month
    ahead.
- **Payment.** In the sandbox, `POST /listing-fee-invoices/{invoiceId}/sandbox-payments`
  reports an outcome to the fake provider. Its signed event goes through the existing
  inbox. A new `PaymentEventRouter` in the payments module hands each event to the module
  that claims it:
  - the fee module claims any `payment.*` event whose reference is an invoice's;
  - everything else goes to the bookings path, as before.

  Only that verified event marks an invoice paid (FEE-006). In one transaction it marks
  the invoice paid, grants its period, and posts `listing_fee_paid`, debiting provider
  clearing and crediting platform revenue by the total (FEE-007, FEE-008). Every event is
  recorded in `listing_fee_payment_events`:
  - processing and failure are recorded and change nothing;
  - a wrong amount or currency goes to reconciliation (`amount_mismatch`);
  - so does a second capture of a paid invoice (`invoice_already_paid`), and a payment
    for a voided one (`invoice_void`).

- **A receipt.** `GET /listing-fee-invoices/{invoiceId}/receipt` is built from the
  invoice's stored figures and its `listing_fee_paid` posting, read by source, and
  nothing else. It is refused unless the invoice is paid, and refused if the ledger's
  revenue differs from the invoice's total (FEE-009, INV-B10).
- **Switch.** Issuing and paying need `FEATURE_PAYMENTS`, which is on in development
  and tests against the sandbox only. Production still refuses the sandbox with payments
  on, so production has no fee collection until [GATE-PSP].

### Contract change for the frontend

- New `fees.ts`:
  - `FeeTaxTreatment`, `ListingFeeStanding` and `ListingFeeInvoiceStatus`;
  - `ListingFeeView`, `ScheduleListingFeeRequest` and `ListingFeeListQuery`;
  - `ListingFeeInvoiceView`, `ListingFeePeriodView` (end exclusive) and
    `IssueListingFeeInvoiceRequest` (empty);
  - `ListingFeeInvoiceListQuery`, `ListingFeeReceiptView`, `ListingFeeReceiptLine` and
    `SandboxListingFeePaymentRequest`.
- New error codes, each answering `409`: `LISTING_FEE_NOT_SCHEDULED`,
  `LISTING_FEE_CHANGE_TOO_EARLY`, `LISTING_FEE_INVOICE_OPEN` and
  `LISTING_FEE_INVOICE_STATE_INVALID`.
- `LedgerPostingKind.ListingFeePaid`, and four audit actions.
- New routes: `GET /listing-fees`, `POST /admin/listing-fees`,
  `POST` and `GET /listings/{listingId}/fee-invoices`,
  `GET /listing-fee-invoices/{invoiceId}`, `GET …/receipt` and `POST …/sandbox-payments`.

Additive only: no existing type or route changed. OpenAPI and Postman are regenerated.

### The migration: `ListingFees1796460000000`

Hand-written and forward-only. Every foreign key has an index.

- **`listing_fees`**, append-only (`listing_fees_immutable`):
  - `listing_fees_not_backdated`: `effective_from >= created_at`;
  - `listing_fees_one_per_instant (intent, currency, effective_from)`;
  - `listing_fees_tax_treatment_valid`, `listing_fees_amount_positive`;
  - `listing_fees_never_reach_issued_invoice`: a fee may not take effect at or before
    any invoice already issued for its intent and currency. Inserting a fee and issuing
    an invoice take the same transaction-scoped advisory lock per intent and currency
    (`pmtp_listing_fee_lock`), so the two are ordered and neither reads the other stale.
- **`listing_fee_invoices`:**
  - `listing_fee_invoices_fee_from_schedule`: a composite foreign key to the entry's
    `(id, intent, currency, amount_minor, tax_treatment)`, so the fee on an invoice is
    its entry's, exactly;
  - `listing_fee_invoices_fee_in_force` (trigger): the cited entry is the latest in
    force at `issued_at`;
  - `listing_fee_invoices_listing_matches` (trigger): the listing's organization and
    intent;
  - `listing_fee_invoices_tax_follows_treatment`, `total_is_fee_plus_tax`,
    `tax_not_negative`, `period_valid`, `paid_complete`, `void_complete`;
  - `listing_fee_invoices_figures_fixed` (trigger): no figure, period, reference or key
    ever changes, and no invoice is deleted;
  - `listing_fee_invoices_settled_once` (trigger): issued to paid, or issued to void,
    and nothing else;
  - `listing_fee_invoices_issue_once (listing_id, issue_key)`,
    `reference_once (provider, provider_reference)`;
  - partial unique indexes: `one_open` (one issued invoice per listing) and
    `one_per_period` (one invoice not void per listing and period start).
- **`listing_fee_periods`:**
  - `one_per_invoice`;
  - `no_overlap`: an exclusion constraint on `(listing_id, daterange)`;
  - `from_paid_invoice` (trigger): only for a paid invoice, for exactly its dates;
  - `immutable` (trigger).
- **`listing_fee_invoices_paid_grants_period`:** a deferred constraint trigger. A paid
  invoice must have its period by commit.
- **`listing_fee_payment_events`:** `listing_fee_payment_events_once (provider,
provider_event_id)`, append-only.

**Fresh database:** the integration and e2e global setup rebuild the schema from every
migration on each run.

**Populated database:** a temporary spec, deleted after the run and not committed, did
the following:

1. built the catalogue world, made a draft listing, scheduled a fee, and issued and paid
   an invoice;
2. reverted this migration;
3. counted the other rows;
4. applied it again;
5. counted again, then invoiced and paid the listing that already existed, at a new fee.

```
BEFORE {"listings":1,"properties":2,"organizations":2,"postings":1,"audit":72} periods=[{"invoice_id":"27bd4cff-…","period":"[2027-03-14,2027-04-14)"}]
DOWN: listing-fee tables left 0
UP: applied ["ListingFees1796460000000"]
AFTER: invoice 17500 GHS, periods ["[2027-03-14,2027-04-14)"]
✓ reverts and applies again over existing rows, and the existing listing is then invoiced and paid
```

The ledger posting outlived the revert, because the ledger is append-only. That is
expected: `down()` exists for development, and the migration is forward-only.

### INV-B11: a fee comes from the schedule in force at invoicing, never from the client

`test/integration/listing-fees.spec.ts` (17 tests) and `test/e2e/listing-fees.e2e-spec.ts`.

| Case                                                                                                                                                                                                                                                            | Proves                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| An increase after an invoice is issued: the invoice's stored row is byte-identical before and after, it is paid at its own fee, and the next invoice carries the increase                                                                                       | INV-B11, FEE-016                    |
| A decrease after an invoice is issued: the invoice is untouched and still owed in full, a payment of the lower amount goes to reconciliation, and the next invoice carries the decrease                                                                         | INV-B11, FEE-016                    |
| A change scheduled ahead applies to invoices issued from its instant, and to none before                                                                                                                                                                        | FEE-016                             |
| Five rounds of six concurrent issues racing one fee change at one instant: every invoice carries the fee in force at its own instant, and the change is accepted or refused accordingly. Recorded: "fee changes that took effect while racing invoices: 4 of 5" | INV-B11 under concurrency           |
| Raw SQL: an invoice citing one entry with another's amount, or citing an entry not in force at its instant, is refused                                                                                                                                          | `fee_from_schedule`, `fee_in_force` |
| Raw SQL: no change to an issued invoice's figures, and no deletion                                                                                                                                                                                              | `figures_fixed`                     |
| Raw SQL: a fee change taking effect at or before an issued invoice is refused                                                                                                                                                                                   | `never_reach_issued_invoice`        |
| A fee change and an invoice at the same instant, forced: the change waits on the invoice's lock (seen in `pg_stat_activity`), is refused at its commit and accepted after its rollback                                                                          | the shared advisory lock            |
| HTTP: a body naming `amount`, `fee` or `listingFeeId` answers 422                                                                                                                                                                                               | INV-B11 at the edge                 |

### INV-B12: one paid invoice grants exactly one period

`test/integration/listing-fee-periods.spec.ts` (16 tests). The payment use-case takes no
lock of its own before deciding to pay, and updates the invoice with no status predicate,
so whatever these tests prove, the database proves.

| Case                                                                                                                                                                                                                                     | Proves                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| One event: paid, one period, one posting, in one transaction                                                                                                                                                                             | FEE-006 to FEE-008                                                  |
| Processing and failure recorded, a wrong amount or currency reconciled, nothing granted                                                                                                                                                  | INV-B3 pattern, PAY-020                                             |
| A repeat of the event is a duplicate; a second capture is reconciled                                                                                                                                                                     | INV-B2 pattern                                                      |
| One signed delivery accepted eight times at once through the inbox: one inbox entry, paid once, and the event never reaches the guest-payment path                                                                                       | INV-B2, the router                                                  |
| A forged signature and a tampered body are refused; a processing and a failure older than the capture are recorded and change nothing; a signed payment for no invoice and no booking becomes an `unmatched_payment` reconciliation item | INV-B3, INV-B4, PAY-020                                             |
| The same event applied eight times at once, five rounds: one paid, seven duplicates, one period, one posting                                                                                                                             | INV-B12                                                             |
| Six different captures of one invoice at once, five rounds: one paid, five reconciled `invoice_already_paid`                                                                                                                             | INV-B12                                                             |
| A late payment racing the invoice's replacement, six rounds: never both paid and void, and a replacement after a payment follows the paid period                                                                                         | INV-B12 with the void path                                          |
| The same race, forced: the replacement waits on the payment's row lock, then follows the paid period after commit, and voids the invoice after rollback                                                                                  | the fix below                                                       |
| A repeat of one request, held by a lock between its lookup by key and its lookup of the open invoice, while the first request commits in between: replayed, one invoice                                                                  | FEE-005, the second fix below                                       |
| Eight issues with distinct keys at once: one invoice, seven `LISTING_FEE_INVOICE_OPEN`. Eight with one key: one invoice for all eight                                                                                                    | FEE-005                                                             |
| Raw SQL, four writers at a barrier: four payments of one invoice, one lands, three refused by `settled_once` (five rounds)                                                                                                               | `settled_once`                                                      |
| Raw SQL, four more grants of a paid invoice at a barrier: none lands, each refused by `one_per_invoice`                                                                                                                                  | `one_per_invoice`                                                   |
| Raw SQL: a later invoice for an overlapping period cannot be paid                                                                                                                                                                        | `no_overlap`                                                        |
| Raw SQL, forced: a second payment of one invoice waits on the first, is refused at its commit and accepted after its rollback                                                                                                            | the row lock and `settled_once`                                     |
| Raw SQL: a period for an unpaid invoice, a paid invoice with no period at commit, and any change to a period, an event or a paid invoice are refused                                                                                     | `from_paid_invoice`, `paid_grants_period`, the append-only triggers |

`listing_fee_invoices_one_open` means a listing has one open invoice at a time, so two
writers can only ever compete for the same invoice. Its row lock and `settled_once`
decide that contest, and `one_per_invoice` backs them. Two invoices for overlapping
periods can meet only one after the other, where `no_overlap` refuses the second. There
is no concurrent test of `no_overlap` because no concurrent path to it exists.

### Bug found by the new tests

The race between a late payment and the invoice's replacement failed at first: in one
round the payment committed, and the replacement was still issued for the period just
paid (`expected '2027-03-15' to be '2027-04-14'`). Paying that replacement would have
been refused by `no_overlap` on every retry. The replacement voided the open invoice
with `WHERE id = … AND status = 'issued'`, which matched no row once the payment
committed, and nothing said so.

It now voids by id alone, so `settled_once` refuses when the invoice was paid first. That
refusal is retryable, and the retry reads the paid period. The forced test above was
written for it. It passes, and fails against the old line with the same message.

### Second bug, found by CI

CI's first run of this pull request failed "eight repeats of one request": 4 of the 8
were refused with `LISTING_FEE_INVOICE_OPEN` instead of being given the invoice their
own key had created. Locally it passed ten runs in ten, and it had failed once during
the `one_open` mutation run.

Under READ COMMITTED, each statement sees what had committed when it began. A repeat
looked for its key and found nothing, because the first request had not committed. The
first request then committed, and the repeat found an open invoice for the same period.
It answered as if a different request held that invoice.

An open invoice that carries the request's own key is now a replay. A new test makes the
gap deterministic. A raw transaction holds `listing_fee_periods` in `ACCESS EXCLUSIVE`
mode, which stops the repeat between its two lookups, and the first request's invoice is
committed in that moment. The test passes with the fix and fails without it, with
`LISTING_FEE_INVOICE_OPEN`, as CI did.

### INV-B10: a receipt is reproducible from the invoice and the ledger

CR-001 has since withdrawn INV-B10 and raised this property as INV-B13, with a test of its
own: see the CR-001 follow-up at the end of this file.

The receipt reads only the invoice's stored figures and its `listing_fee_paid` posting,
found by source. `listing-fees.spec.ts` and the e2e check:

- one line, the fee, for the period;
- the total the ledger credited to revenue;
- no tax line, and no `tax` text anywhere in the receipt;
- refused before payment (`409 LISTING_FEE_INVOICE_STATE_INVALID`).

### Negative controls: the mutation run

Both specs (31 tests at the time) ran unchanged against a disposable database, once per
mutation. A throwaway global setup ran the normal migration rebuild, then removed one
guard. A check inside a function was removed by rewriting that function's
`pg_get_functiondef` with the condition made `false`. The setup printed the remaining
listing-fee triggers and constraints for each run. The setup, its config and the
database were deleted afterwards, and nothing of them is committed.

| Removed                                                                                                | Exit | Result                  | What failed                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------ | ---- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nothing                                                                                                | 0    | 31 passed               |                                                                                                                                                                                                                                                                                     |
| Every B12 guard: `settled_once`'s update check, `one_per_invoice`, `no_overlap`, `payment_events_once` | 1    | **9 failed**, 22 passed | Every INV-B12 race and layer. The same event applied eight times at once paid 8 times; six different captures of one invoice paid 6 times; four barrier payments all landed; four extra grants all landed; the overlapping invoice was paid; the forced second payment never waited |
| `settled_once`'s update check alone                                                                    | 1    | **5 failed**, 26 passed | The void-or-pay race and its forced version, the barrier payments, the forced second payment, the paid-invoice-voided case                                                                                                                                                          |
| `one_per_invoice` and `no_overlap`                                                                     | 1    | **2 failed**, 29 passed | The extra grants (4 landed), the overlapping invoice (accepted)                                                                                                                                                                                                                     |
| `paid_grants_period` (the deferred trigger)                                                            | 1    | **1 failed**, 30 passed | A paid invoice with no period committed                                                                                                                                                                                                                                             |
| `one_open`                                                                                             | 1    | **1 failed**, 30 passed | One of eight repeats of one request failed rather than returning the invoice; `one_per_period` still held the distinct-key race to one invoice                                                                                                                                      |
| `fee_in_force`'s check and the composite FK `fee_from_schedule`                                        | 1    | **2 failed**, 29 passed | The race at one instant (3 invoices carried a fee not in force at their instant); the raw invoice citing the wrong entry was accepted                                                                                                                                               |
| `never_reach_issued_invoice` and the advisory lock in both triggers                                    | 1    | **4 failed**, 27 passed | The increase case; the race at one instant (6 invoices carried the wrong fee); the raw early change; the forced ordering ("backend never waited on the first writer")                                                                                                               |
| `figures_fixed`'s update check                                                                         | 1    | **1 failed**, 30 passed | A figure change was refused by `settled_once` instead, which the test, pinned to the constraint's name, caught                                                                                                                                                                      |

Two results a reviewer should know:

- **With `settled_once` removed, the two use-case races still pass.** A second payment
  inserts a second period, which `one_per_invoice` refuses, and the retry reads the
  invoice as paid. So that guard is backed up, not missing. The barrier and forced tests
  catch its removal.
- **With `fee_in_force` and the FK removed, the increase and decrease cases still
  pass.** The use-case finds the right fee itself. The database guard is what the raw and
  racing cases prove, and they fail.

The forgery, out-of-order and unmatched test was added after the mutation run. It tests
the inbox and the router, not a fee guard.

### Recorded output

`listing-fees.spec.ts` and `listing-fee-periods.spec.ts`, run three times in a row
against a rebuilt database, after the forgery test was added and before the CI fix (32
tests):

```
run 1  fee changes that took effect while racing invoices: 4 of 5
       late payments racing a replacement: paid, paid, paid, paid, paid, paid
       Test Files 2 passed (2)   Tests 32 passed (32)   exit 0
run 2  the same two lines         Tests 32 passed (32)   exit 0
run 3  the same two lines         Tests 32 passed (32)   exit 0
```

After the CI fix, three more runs (33 tests):

```
run 1  fee changes that took effect: 4 of 5   late payments: paid ×6   Tests 33 passed (33)   exit 0
run 2  fee changes that took effect: 3 of 5   late payments: paid ×6   Tests 33 passed (33)   exit 0
run 3  fee changes that took effect: 4 of 5   late payments: paid ×6   Tests 33 passed (33)   exit 0
```

The free-running payment-against-replacement race went the payment's way in every round
of every run. That is why its forced version exists. It drives both endings
deterministically, and it is the test that caught the bug.

Also run: `tenant-scoping-tables.spec.ts` (222 tests, `listing_fee_invoices` added to
its tables), `listing-fees.e2e-spec.ts` (3), `identity-authorization.e2e-spec.ts` (23),
`fee.policies.spec.ts` (33), `fee-rules.spec.ts` (20) and `pay-boundaries.spec.ts` (25,
over the regenerated OpenAPI).

### Decisions a reviewer might make differently

Each is reversible, and the prompt was silent on each.

- **The invoice's currency is the listing's price currency.** A listing has one, so the
  organization never chooses. A listing with no price cannot be invoiced.
- **`commercial_lease` may carry a fee.** The prompt names sale, long-term rent and short
  stay. The schedule accepts every listing intent rather than refuse one that exists.
- **A fee takes effect from an instant, not a date.** It may not be in the past, so no
  fee is backdated. "From the next invoice" is then exact: the invoice's instant decides.
- **Who is billed.** The listing organization's administrators, agents and finance
  members issue and pay. Any member reads. So do platform administrators, finance
  operators and support agents.
- **Periods.** The next period follows the last paid one while that runs, otherwise it
  starts today. Renewal is limited to the next period, invoiced once less than a month
  remains. Months are calendar months in the property's zone, clamped at the month's end.
- **A stale open invoice is voided and replaced** at the fee then in force, once its
  period has begun unpaid. A late payment for it is reconciled and grants nothing.
- **A second distinct capture of a paid invoice** is reconciled with no posting. Money
  the provider took twice is for finance to refund outside the platform.
- **Issuing requires `FEATURE_PAYMENTS`.** See the product-owner flag below.
- **The posting's source is the invoice,** so the receipt finds it by source and kind.
- **A fee is greater than zero.** A free intent is no fee scheduled, which refuses
  invoicing with `LISTING_FEE_NOT_SCHEDULED`.
- **A new reviewed scoping bypass:** `OrganizationScope.forSystem('fee-billing', ids)`,
  used where a payment event or issue key must find an invoice before the organization
  is known. ADR-0008 counts each `forSystem` task as a reviewed bypass.
- **One handler for `payment.received`.** The bookings path used to register it. A
  `PaymentEventRouter` in the payments module now owns it and asks claimants first, with
  the bookings path as the fallback. The dormant guest-payment specs ran unchanged in
  `pnpm verify`.

### For the product owner

When slice 5 makes a paid period a condition of publication (FEE-010), production cannot
publish any listing while `FEATURE_PAYMENTS` is off. It stays off until a real provider
is authorised [GATE-PSP]. Either the gate waits for [GATE-PSP], or slice 5 needs a
decision on publishing without a paid period until then.

### Not done in this slice

- **FEE-010 to FEE-012 and FEE-015:** the publish gate, lapse and withdrawal (slice 5).
  INV-D8 waits on them.
- **FEE-013** stays `in-progress`. The custody-language scan passes over the regenerated
  OpenAPI and contracts. The fee module's statement of its boundary waits on slice 5.
- **PAY-020's finance queue for fee payments.** A mismatched or duplicate fee capture is
  recorded as `reconciliation` in `listing_fee_payment_events`, but raises no finance
  queue item yet (slice 6). An unmatched payment already does, through the bookings path.
- **Notifications** for an invoice issued, paid or voided (MSG, slice 6).
- **Reconciliation runs and disputes** for fees (slice 6).
- **No finance view** lists fee invoices across organizations.
- **INV-B1 to B4 and B6 for fee payments:** the patterns are shown here, but their rows
  were not re-recorded.

### Verification

`pnpm verify` ran in a clean worktree after `pnpm bootstrap`, against its own test
database, with its exit code read directly:

- **First run (`f9ea488`): exit 1.** The phase 3 cross-organization test derives its
  route inventory from OpenAPI by prefix. `POST` and `GET /listings/{listingId}/fee-invoices`
  fall under `/listings/`, so its inventory had two routes with no case. They are listed
  as a later phase's routes, as phase 6's are. `listing-fees.e2e-spec.ts` now refuses them
  to another organization's administrator as well as to the mandated agency (`6f01cb8`).
- **Second run (`6f01cb8`): exit 1.** One failure, in `viewings.spec.ts`, phase 5: "never
  books an attendee into two viewings at once" received a raw `40P01` where it expected
  `ATTENDEE_UNAVAILABLE`. This slice does not touch viewings. On `main` at `cf153b8`, in
  the same clean worktree, that test failed **2 of 12** runs. On this branch it failed
  **1 of 8**. It is the deadlock phase 5's evidence describes. Its retry
  (`runWithConflictRetry`, three attempts) is sometimes exhausted when six requests race.
  Nothing is double-booked: the losing request reports the deadlock instead of a clash.
  The test is unchanged. The defect is recorded below for a follow-up.
- **Third run (`6f01cb8`): exit 0.**

```
unit         Test Files 65 passed (65)   Tests 1909 passed (1909)
integration  Test Files 45 passed (45)   Tests 880 passed (880)
e2e          Test Files 29 passed (29)   Tests 305 passed (305)
realtime     Test Files 2 passed (2)     Tests 6 passed (6)
```

**CI, first run (`7b59cad`): Tests failed.** One failure, the race above, now fixed. The
later local runs and the CI run that licensed the merge are those of the fixing commit,
recorded in the pull request.

**Pre-existing defect, for a follow-up (TRK-008):** viewings' calendar writes can still
return `40P01` to a requester when six or more requests race for one attendee, about one
run in eight. More attempts, or ordering the writers by a lock, would close it. It belongs
in a fix to the viewings module, not in a fees pull request.

_Closed on 2026-12-18, in `lost-race-refusals.md`: an exhausted retry is now refused in
the path's own code, `ATTENDEE_UNAVAILABLE` here._

### Slice boundary handoff

- **Branch:** `feat/fees-schedule`, from main at `cf153b8`. One pull request. It carries:
  - the migration `ListingFees1796460000000`;
  - an additive contract change (`fees.ts`, four error codes, a ledger kind, four audit
    actions, seven routes);
  - the new system task `fee-billing`;
  - the payment-event router.

  It changes no ADR status. It marks INV-B10, INV-B11 and INV-B12 `verified`.

- **Next:** slice 5 of `phase-07-listing-fees.md`, the publish gate and lapse, which
  needs the product owner's answer above first.
- **Uncommitted:** nothing. The untracked `docs/testing/` is not ours. The local branch
  `feat/payouts-approval-execution` holds slice 5b and is not pushed.

## Listing-fees slice 5 evidence: the publish gate and lapse, 2026-12-13

Prompt: [`phase-07-listing-fees.md`](../../prompts/phase-07-listing-fees.md), slice 5.
Requirements: FEE-010, FEE-011, FEE-012 and FEE-015 (`verified`). Invariant: INV-D8
(`verified`).

### The product owner's answer

Slice 3 asked: with `FEATURE_PAYMENTS` off in production until [GATE-PSP], a gate on a
paid period would let production publish nothing. The product owner answered on
2026-12-13. The answer is recorded in ADR-0010 under "Settled after acceptance", in its
own commit, before any code:

- **What gates publication:** whether a fee is in force for the listing's intent and
  currency, not `FEATURE_PAYMENTS`. No fee scheduled means nothing is owed, and the
  listing publishes.
- **Production** publishes normally until an administrator schedules the first fee, and
  enforces it from that moment with no deploy and no code change.
- **Scheduling a fee never withdraws a listing that was never invoiced.** The first fee
  starts the invoicing and a response window. Withdrawal follows only an unpaid period
  that has ended.

INV-D8 is reworded to match, in `invariants.md` and the matrix. A listing is visible
only while it stands for its listing fee.

### What a listing's fee standing is now

One database function, `pmtp_listing_fee_standing(listing, instant)`, answers for:

- the publish gate;
- the public read and search's filter;
- both jobs;
- the triggers below.

None of them can disagree with another. It gives one of four answers:

| Standing          | When                                                                                                                                               | Publishable | Visible if published |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | -------------------- |
| `not_owed`        | No fee is in force for the listing's intent and the currency it is priced in                                                                       | yes         | yes                  |
| `paid`            | A paid period covers the present, dated in the property's own zone                                                                                 | yes         | yes                  |
| `response_window` | The listing is published, it was published before the first fee for its intent and currency took effect, and that fee's first period has not ended | no          | yes                  |
| `unpaid`          | None of these                                                                                                                                      | no          | no                   |

- **The gate (FEE-010).** `fee_paid` joins the gate's conditions, with every other unmet
  condition still listed. The fees module answers it through `ListingConditionProviders`,
  as media and short-stay bookability do, so listings never imports fees. A listing being
  published is never in its window. A published listing being re-evaluated can be.
- **Visibility (INV-D8).** `ListingDirectory.isPublic` and `publicAmong` ask the same
  question at the moment of reading. So the direct read, search, enquiries, viewings and
  quotes stop showing a listing the instant its period ends, before any job runs.
- **The response window.** It is one calendar month from the first fee's start, in the
  property's zone, clamped at a month's end as invoice periods are. The fee fixes it, not
  an invoice, so voiding and reissuing an invoice cannot stretch it. A test proves that.
- **The billing job.** `ListingFeeBillingJob` issues each listing in its window that has
  no unpaid invoice the invoice for its next period. It issues as the system, so
  `issued_by` is null and the audit actor is `system`. Its key is derived from the listing
  and the fee's start, so a rerun replays it. It never withdraws anything. Invoicing needs
  `FEATURE_PAYMENTS`: with it off and a listing to bill, the run fails and is recorded as
  failed, rather than skipping in silence.
- **Lapse (FEE-011).** `ListingFeeLapseJob` finds published listings in `unpaid` standing.
  It withdraws each through `ListingLifecycle`, the gate's withdrawal path, as the new
  cause `fee_lapsed`, in its own transaction:
  - the organization is told;
  - `listing.unpublished` reaches search;
  - each run is recorded in `job_runs`.

  The eligibility sweep and the gate's reactions leave a failure that is only `fee_paid`
  to it, so a lapse is always recorded as `fee_lapsed`.

- **Renewal (FEE-012).** The next period follows the paid one, so a renewal paid before
  the end is `paid` from the new period's first day. The listing is public at 23:59:59
  and at 00:00, and the lapse job finds nothing.
- **Withdrawn mid-period (FEE-015).** Moderation or a lost condition withdraws a listing
  as before, and it is hidden at once. Then:
  - nothing is refunded or extended: periods are immutable and the ledger append-only;
  - while any gate condition except the fee still fails, the invoice use-case refuses it
    with `LISTING_FEE_INVOICE_STATE_INVALID`, naming those conditions;
  - once they hold again, it is invoiced from where its paid period ends;
  - a listing withdrawn as `fee_lapsed` meets this at once, so it can return.

### Contract change for the frontend

- `PublishCondition.FeePaid` (`fee_paid`): a new value in a refused publication's
  `unmetConditions`.
- `ListingWithdrawalCause.FeeLapsed` (`fee_lapsed`): a new value in a listing's
  `withdrawal.cause`, and in OpenAPI.
- `LISTING_FEE_INVOICE_STATE_INVALID` now also answers an invoice for a listing whose
  withdrawal still holds, with `unmetConditions`.
- `LISTING_FEE_CHANGE_TOO_EARLY` now also answers a first fee that would take effect at
  or before a publication already made.

No route is added or changed. The two values are additive, but a client that switches
exhaustively over either enum has a new case to handle. OpenAPI is regenerated; the
Postman collection did not change.

### The migration: `ListingFeePublication1796470000000`

Hand-written and forward-only. It adds:

- `fee_lapsed` to `listings_withdrawal_cause_valid`.
- **The standing function** `pmtp_listing_fee_standing`, and two batch readers for the
  jobs: `pmtp_listings_fee_lapsed` and `pmtp_listings_fee_uninvoiced`. With them, the
  fees module never reads the listings table itself.
- **`listings_published_with_fee_paid`** (trigger). A listing becomes published only in
  `not_owed` or `paid` standing at its publication instant. It takes
  `pmtp_listing_fee_lock` first, so a first fee and a publication at one instant are
  ordered.
- **`listings_fee_lapse_only_when_unpaid`** (trigger). A withdrawal as `fee_lapsed` is
  refused unless the listing is `unpaid` at that write, read afresh by the statement.
- **`listing_fees_never_reach_publication`.** The slice 3 fee guard is replaced to refuse
  a first fee that would take effect at or before a publication already made. Without
  it, a publication that saw no fee could find one in force at its own instant
  afterwards.
- **System-issued invoices.** `listing_fee_invoices.issued_by` becomes nullable, for an
  invoice the system issues. A new trigger, `listing_fee_invoices_issuer_fixed`, keeps it
  fixed once set. The slice 3 guard compares with `<>`, which a null slips past when the
  same write also settles the invoice.

**Fresh database:** the integration and e2e global setup rebuild the schema from every
migration on each run.

**Populated database:** a temporary spec, deleted after the run and not committed:

1. built a catalogue world, with one listing published before a fee and one invoiced,
   paid and published after it;
2. reverted this migration and counted the rows;
3. applied it again and counted them again;
4. ran both jobs.

```
BEFORE {"listings":2,"published":2,"fees":1,"invoices":1,"periods":1,"postings":1,"audit":96}
DOWN: slice 5 functions left 0 {"listings":2,"published":2,"fees":1,"invoices":1,"periods":1,"postings":1,"audit":96}
UP: applied ["ListingFeePublication1796470000000"] {...the same counts}
AFTER: standing early response_window paid paid
AFTER: billing 1 1 lapse 0 0
✓ reverts and applies again over existing rows, and then bills the catalogue it finds
```

`down()` refuses while a system-issued invoice exists, because the slice 3 schema cannot
hold one. It exists for development only.

No release carries slice 3, since `v0.5.0` was cut from `cf153b8`, so no deployed
database holds a fee. A listing published after a fee took effect but before this
migration would read `unpaid` on upgrade. Only a development database can be in that
state.

### INV-D8: a listing is visible only while it stands for its listing fee

`test/integration/listing-fee-publication.spec.ts` (22 tests), and
`test/e2e/fee-publication-journey.e2e-spec.ts`.

| Case                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Proves                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| No fee scheduled: publishes, `not_owed`, and invoicing answers `LISTING_FEE_NOT_SCHEDULED`                                                                                                                                                                                                                                                                                                                                                                                                                 | The product owner's answer                       |
| A fee in force: refused with `fee_paid` alone, and with `fee_paid` among every unmet condition; published once paid                                                                                                                                                                                                                                                                                                                                                                                        | FEE-010, INV-D1                                  |
| A fee for another intent, or another currency, is not owed; a fee scheduled ahead is owed only from its instant                                                                                                                                                                                                                                                                                                                                                                                            | FEE-010                                          |
| A catalogue of four rents and a sale published before the first fee: all stay public, the sweep and the lapse job touch nothing, and the billing job invoices each rent once, as the system, for the window. One renews. At the window's last second all four are up. At 00:00 the three unpaid ones are hidden before any job runs. The sweep leaves them, and the lapse job withdraws exactly those three, with notices and outbox events. One then pays, is invoiced from the window's end, and returns | The product owner's answer, FEE-011, INV-D8      |
| A listing published after the fee was scheduled but before it took effect gets the same window, from the fee's day                                                                                                                                                                                                                                                                                                                                                                                         | The window is fixed by the fee                   |
| Voiding and reissuing the window's invoice on its last day does not stretch the window                                                                                                                                                                                                                                                                                                                                                                                                                     | The window is fixed by the fee                   |
| A renewal paid before the end: public at 23:59:59 and 00:00, and the lapse job finds nothing                                                                                                                                                                                                                                                                                                                                                                                                               | FEE-012                                          |
| No renewal: hidden at 00:00 before the job, withdrawn as `fee_lapsed` by it, refused publication with `fee_paid`                                                                                                                                                                                                                                                                                                                                                                                           | FEE-011                                          |
| The same period read in Tokyo: paid at 14:59:59 UTC on the last day, unpaid at 15:00:00                                                                                                                                                                                                                                                                                                                                                                                                                    | Dated in the property's zone, never the server's |
| Five rounds of the lapse job racing four renewals at the instant a period ends: every renewal pays, and each listing is either still published or withdrawn as `fee_lapsed` with its new period, then published again through the gate                                                                                                                                                                                                                                                                     | INV-D8, FEE-012 under concurrency                |
| Forced, the renewal commits first. The lapse is held at its write by a `SHARE` lock on `listings`, seen waiting in `pg_stat_activity`. The renewal commits; the lapse's write is refused and the listing stays published: 4 examined, 3 withdrawn                                                                                                                                                                                                                                                          | `listings_fee_lapse_only_when_unpaid`            |
| Forced, the lapse commits first. The renewal is held before its period by a `SHARE` lock on `listing_fee_periods`. The lapse withdraws all four; the renewal then pays, and the listing returns through the gate                                                                                                                                                                                                                                                                                           | Both orders end consistently                     |
| Five rounds of three publications and the first fee for a new currency at one instant, the fee started later each round: nothing published is ever `unpaid`. A refused fee answers `LISTING_FEE_CHANGE_TOO_EARLY`; a refused publication answers `PUBLISH_GATE_FAILED` with `fee_paid`                                                                                                                                                                                                                     | INV-D8 at the first fee                          |
| Forced, the fee holds its lock uncommitted. A publication that read no fee waits in its trigger; it is refused with `fee_paid` at the fee's commit and published after its rollback                                                                                                                                                                                                                                                                                                                        | `listings_published_with_fee_paid` and the lock  |
| Forced, a raw publication holds the lock. The first fee waits, then is refused for reaching back over it; a second later it is accepted, and the listing has its window                                                                                                                                                                                                                                                                                                                                    | `listing_fees_never_reach_publication`           |
| Raw SQL: a publication with a fee owed and no paid period is refused, and accepted once paid; a `fee_lapsed` withdrawal of a paid listing or one in its window is refused, and accepted once unpaid; a first fee over a publication is refused; a system invoice's issuer cannot be set while it is voided                                                                                                                                                                                                 | Each guard, with no application code in front    |
| HTTP: refused 422 with `fee_paid`; invoiced, paid in the sandbox, published; a guest reserves for free and the agency accepts; at the period's end `GET /published-listings/{id}` answers 404 at once; the lapse job withdraws it as `fee_lapsed`; the guest's stay stays confirmed                                                                                                                                                                                                                        | The phase prompt's journey                       |

### FEE-015: withdrawn mid-period

| Case                                                                                                                                                                                                                                                                                                                | Proves                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| The agency's paid listing loses its mandate. It is hidden; its period and the whole ledger are unchanged. A renewal within a month of the end is refused with `authority_held`, and the billing job skips it. After a new mandate it is invoiced from the end of its paid period, not extended, and published again | FEE-015                |
| A paid listing taken down by a moderator is hidden before the reaction runs, then withdrawn as `moderation`. Its period is unchanged, and an invoice is refused with `not_taken_down`                                                                                                                               | FEE-015                |
| A listing withdrawn as `fee_lapsed` is invoiced and published again (in the catalogue case above)                                                                                                                                                                                                                   | The prompt's exception |

### Negative controls: the mutation run

The new spec ran unchanged against a disposable database, once per mutation. A
throwaway global setup ran the normal migration rebuild and then removed one guard, and
printed the remaining slice 5 triggers. A check inside a function was removed by
rewriting that function's `pg_get_functiondef` with the check made false. The setup, its
config and the database were deleted afterwards. Nothing of them is committed.

| Removed                                                                                                                                                              | Exit | Result                  | What failed                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nothing                                                                                                                                                              | 0    | 22 passed               |                                                                                                                                                                                                         |
| Every INV-D8 guard: `listings_fee_lapse_only_when_unpaid`, `listings_published_with_fee_paid` with its lock, and the check of `listing_fees_never_reach_publication` | 1    | **6 failed**, 16 passed | The free race of the first fee and publications published a listing `unpaid`; both forced first-fee orderings never waited; the raw publication, the raw lapses and the raw first fee were all accepted |
| `listings_fee_lapse_only_when_unpaid` alone                                                                                                                          | 1    | **2 failed**, 20 passed | Forced renewal-first: the lapse withdrew the listing its renewal had just paid for (`affected` 4, not 3); the raw lapse of a paid listing was accepted                                                  |
| `listings_published_with_fee_paid` (the trigger and its lock)                                                                                                        | 1    | **3 failed**, 19 passed | Both forced first-fee orderings ("no backend ever waited"); the raw publication with a fee owed was accepted                                                                                            |
| The lock alone, the trigger's check kept                                                                                                                             | 1    | **3 failed**, 19 passed | The free race published a listing `unpaid`; both forced orderings never waited                                                                                                                          |
| The check of `listing_fees_never_reach_publication`                                                                                                                  | 1    | **3 failed**, 19 passed | The free race published a listing `unpaid`; the forced first fee over a held publication was scheduled; the raw first fee was accepted                                                                  |
| `listing_fee_invoices_issuer_fixed`                                                                                                                                  | 1    | **1 failed**, 21 passed | A system invoice's issuer was set in the write that voided it                                                                                                                                           |

Two results a reviewer should know:

- **With the lapse guard removed, the free-running lapse race still passes.** Its window
  is a few statements wide: in every run the renewals and the lapse fell on one side of
  it or the other. That is why the forced test exists. It holds the lapse between its
  decision and its write, and it fails without the guard.
- **With the publish trigger removed entirely, the free first-fee race still passed in
  that run,** because the fee won all five rounds. With the lock removed but the check
  kept, and with the fee guard's check removed, the same free race published a listing
  `unpaid`. The forced tests catch all three.

### Recorded output

`listing-fee-publication.spec.ts` was run three times in a row against a freshly built
test database on 2026-12-13, after the last code change. Each run passed 22 of 22. The
free races print their own tallies:

| Run | Lapse against renewal, 20 races | First fee against publications, 5 rounds               |
| --- | ------------------------------- | ------------------------------------------------------ |
| 1   | renewal first 11, lapse first 9 | fee scheduled 5, refused 0; publications 0, refused 15 |
| 2   | renewal first 12, lapse first 8 | fee scheduled 4, refused 1; publications 3, refused 12 |
| 3   | renewal first 12, lapse first 8 | fee scheduled 4, refused 1; publications 3, refused 12 |

Every free race ends consistently. When renewal wins, the listing stays published and
paid. When lapse wins, the listing is withdrawn as `fee_lapsed`, the payment still
records its period, and the organization publishes again through the gate on that period. Neither outcome leaves a published listing without a paid period.

The free first-fee race is not guaranteed to land both ways: run 1 resolved every round
in the fee's favour. The forced tests are what prove both orders. They hold one
transaction on a lock, observe the other waiting in `pg_stat_activity`, and then release
it, once in each order, for both the lapse-against-renewal race and the
first-fee-against-publication race.

### Decisions a reviewer might make differently

Each is reversible.

- **The response window is one calendar month from the first fee's start, fixed by the
  fee.** The product owner said "the response window"; its length is this slice's
  reading. It matches the first invoice's period when the billing job runs the same day.
  If the job runs later, the window still ends a month after the fee's day.
- **The window holds only while the listing stays published.** A listing paused, expired
  or withdrawn during it must pay before it publishes again.
- **A withdrawn listing is invoiced once every gate condition but the fee holds.** The
  settled rule, "no invoice while withdrawn", read literally would lock a listing out
  for good once its period ended: it could not publish without a paid period, and could
  not be invoiced for one. So the refusal lasts as long as the cause of the withdrawal.
- **The system issues the first invoice; the organization issues renewals.** The billing
  job bills listings in their window only. A paid listing's renewal is still the
  organization's request, as in slice 3. Reminders before a period ends belong to slice 6.
- **The lapse lock is `FOR NO KEY UPDATE`.** It shuts out every other writer of the
  listing, but not a renewal's period insert, which only checks the listing as a foreign
  key. The database's check at the write then decides a lapse that races a renewal. That
  is what the mutation run removes. A `FOR UPDATE` lock would also serialise the two, but
  in the application.
- **The eligibility sweep leaves a fee lapse alone.** Only the lapse job withdraws for
  the fee, so the cause is always `fee_lapsed` and the listing stays invoiceable. If the
  job stops, a lapsed listing stays `published` in its row, but every read already hides
  it, and `job_runs` shows the gap.
- **`ScopedLock` gains `for_no_key_update`.** That is the authorization module's scoped
  repository; nothing else changes there.

### For the product owner

- **Scheduling a fee while `FEATURE_PAYMENTS` is off.** Nothing stops it, as the answer
  asks. In production today it would stop new publication of that intent at once. A month
  later it would withdraw every listing of it, because nobody can pay. The billing job
  records each run as failed while it cannot invoice, so this shows in `job_runs`. Should
  the admin endpoint refuse a fee while collection is off?
- **A fee is per intent and currency.** A listing priced in a currency with no fee owes
  nothing, so an organization could reprice to avoid a fee. Schedule the fee in every
  currency listings use, or decide whether a fee should apply across currencies.

### Not done in this slice

- **Reminders and notices** before a period ends, and for an invoice issued by the
  system (MSG-012 to MSG-020, slice 6). The lapse itself is told through the existing
  `listing_withdrawn` notice.
- **FEE-013** stays `in-progress`, unchanged by this slice.
- **Slice 6:** reconciliation runs, disputes, and the finance queue for fee payments.
- **A read of a listing's fee standing for the frontend.** A refused publication names
  `fee_paid`, and the invoices list shows what is paid. There is no route that says
  "in your window until …".

**Observed, not fixed (PROP-022, INV-D3):** `ListingEligibilitySweep` reads the oldest
200 published listings by `published_at` on every run. A listing that stays eligible
stays in that batch, so with more than 200 published, the sweep never reaches the rest.
Events still withdraw them, and the fee lapse job is not affected, since its batch only
holds lapsed listings and moves on. It belongs in a catalogue fix.

### Verification

`pnpm verify` on 2026-12-13, its exit code read from the shell: **0**.

| Suite       | Files | Tests |
| ----------- | ----- | ----- |
| unit        | 65    | 1909  |
| integration | 46    | 903   |
| e2e         | 30    | 306   |
| realtime    | 2     | 6     |

Two earlier full runs on this branch failed, and neither failure was in a test:

- **The first exited 1, in lint.** `no-unsafe-return` flagged a test helper that
  returned from a client whose type was a union. It was narrowed to the query client.
- **The second exited 2, in typecheck.** Four destructurings in the new spec took the
  first row of a result that might be empty. A helper that throws when no row comes back
  replaced them.

vitest does not typecheck, so both errors had passed in the targeted runs.

### Slice boundary handoff

- **Branch:** `feat/fees-publish-gate`, from main at `9240e05`. One pull request. It
  carries:
  - the migration `ListingFeePublication1796470000000`;
  - an additive contract change (`fee_paid`, `fee_lapsed`);
  - two scheduled jobs, `listing-fee-lapse` and `listing-fee-billing`.

  The ADR-0010 amendment records the product owner's answer. It changes no ADR status.
  It marks INV-D8 and FEE-010, FEE-011, FEE-012 and FEE-015 `verified`, and rewords
  INV-D8 as the answer settled it.

- **Next:** slice 6 of `phase-07-listing-fees.md`: reconciliation, disputes and
  notifications. Its question on chargebacks is for the product owner.
- **Left alone:** the viewings `40P01` under TRK-008, as instructed.
- **Uncommitted:** nothing. The untracked `docs/testing/` is not ours. The local branch
  `feat/payouts-approval-execution` holds slice 5b and is not pushed.

## Listing-fees slice 6 evidence: reconciliation, disputes and notifications, 2026-12-14

Prompt: [`phase-07-listing-fees.md`](../../prompts/phase-07-listing-fees.md), slice 6.

- **Requirements `verified`:**
  - FEE-017 to FEE-020, new and `[DERIVED]`;
  - PAY-050 to PAY-054 (†, reread for fee payments).
- **Invariants:**
  - INV-B6 is `verified` for fee payments;
  - INV-D8 is re-proven for a chargeback, and reworded "for its intent".
- **`in-progress`:** MSG-012 to MSG-020, as one row (see below).
- **Also in this slice:**
  - the eligibility sweep's starvation fixed (PROP-022);
  - `GET /listings/{listingId}/fee-standing` for the billing screens (FEE-020).

### The product owner's three answers

Recorded in ADR-0010 under "Settled after acceptance", dated 2026-12-13, in their own
commit (`1127ab3`) before any code. No ADR status changed.

1. **Scheduling a fee is refused while fee collection is off (FEE-017).**
   - `ScheduleListingFeeUseCase` refuses with `LISTING_FEE_COLLECTION_OFF` (409) after
     authorization and before any write, so the refusal is not only on the route. Someone
     who may not set a fee is still told `FORBIDDEN` first.
   - Production, where `FEATURE_PAYMENTS` is off until [GATE-PSP], can no longer schedule
     the fee that slice 5 warned would withdraw every covered listing a month later.
2. **A fee is per intent, in the platform's billing currency (FEE-018).**
   - `LISTING_FEE_CURRENCY` (default `GHS`) is the one currency a fee is scheduled, quoted
     and invoiced in. A fee in any other currency is refused with 422, rule
     `billing_currency`.
   - The schedule, the advisory lock, the fee in force, the fee guards, standing and the
     jobs' batch readers are all keyed by intent alone.
   - An invoice carries its fee's own currency through slice 3's composite foreign key.
     No conversion and no exchange rate appears anywhere.
   - **Proof:** a listing repriced from GHS into USD owes exactly what it owed before:
     - the same standing view, field for field;
     - the same next invoice: fee, total and currency, compared with a control listing
       left in GHS.
3. **A charged-back fee payment withdraws the listing (FEE-019).**
   - In the transaction that applies the lost dispute, it:
     - writes a `listing_fee_chargebacks` row ending the period on the day of the
       chargeback, in the property's calendar;
     - posts a `reversal` of the `listing_fee_paid` posting through `Ledger.reverse`;
     - writes an audit row and an outbox event.
   - The period row is never edited or deleted. What it still covers is computed by
     `pmtp_listing_fee_period_live(period, ends_on)`.
   - The listing fails the gate at once: standing reads live coverage. The lapse job
     withdraws it as `fee_lapsed` through slice 5's path. It stays invoiceable from that
     day, and returns once paid.

### Contract change for the frontend

Additive except for one change in meaning. `@contracts` gains:

- **Standing:** `ListingFeeStandingView`, with its current-period and response-window
  views.
- **Disputes:**
  - `ListingFeeDisputeView`, `ListingFeeDisputeDetailView`, `ListingFeeDisputeStatus`;
  - the evidence view;
  - the list query, and the request bodies.
- **Reconciliation:**
  - `FeeReconciliationRunView`, `FeeReconciliationItemView` and the resolution view;
  - the outcome and kind unions;
  - the list query, and the request bodies.
- **Error codes:** `LISTING_FEE_COLLECTION_OFF`, `LISTING_FEE_DISPUTE_STATE_INVALID` and
  `RECONCILIATION_ITEM_NOT_OPEN`, each 409.
- **Notice kinds:** `listing_fee_invoice_issued`, `listing_fee_invoice_paid`,
  `listing_fee_period_ending`, `listing_fee_charged_back`.
- **Finance alert kinds:** `reconciliation_item_aged` and `listing_fee_dispute_opened`.
- **Audit actions:** four.

New routes:

| Route                                                       | For                                     |
| ----------------------------------------------------------- | --------------------------------------- |
| `GET /listings/{listingId}/fee-standing`                    | The listing organization; invoice staff |
| `POST /listing-fee-invoices/{invoiceId}/sandbox-disputes`   | Finance staff in person; sandbox only   |
| `GET /admin/listing-fee-disputes`                           | Finance staff                           |
| `GET /admin/listing-fee-disputes/{disputeId}`               | Finance staff                           |
| `POST /admin/listing-fee-disputes/{disputeId}/evidence`     | Finance staff in person                 |
| `POST /admin/fee-reconciliation-runs`                       | Finance staff in person                 |
| `GET /admin/fee-reconciliation-items`                       | Finance staff                           |
| `POST /admin/fee-reconciliation-items/{itemId}/resolutions` | Finance staff in person                 |

**The change in meaning:**

- `ListingFeeView.fee.currency` and every invoice's currency are now always the billing
  currency, never the listing's.
- `POST /admin/listing-fees` refuses another currency.
- The fee list holds one fee per intent per instant, no longer one per intent and
  currency.

No release carries a scheduled fee, so no client has relied on the old meaning.

### The migrations

Both hand-written and forward-only.

**`ListingFeeBillingCurrency1796480000000`:**

- **Refuses a database holding two fees for one intent at one instant,** rather than
  choose between them.
- **Re-keys by intent alone:**
  - `listing_fees_one_per_instant`;
  - the invoice schedule index;
  - `pmtp_listing_fee_lock(intent)`.
- **Rewrites, by intent:**
  - the fee guard;
  - `fee_in_force`;
  - the standing function;
  - the two batch readers;
  - the publish trigger's lock.
- Full `down()`.

**`ListingFeeDisputes1796490000000`:**

- **`listing_fee_disputes`.** `listing_fee_disputes_guarded` allows only these moves:
  - `open` → `open`, `evidence_submitted`, `won` or `lost`;
  - `evidence_submitted` → `won` or `lost`.

  It is final once decided, and is never deleted.

- **`listing_fee_chargebacks`.**
  - One per dispute, and one per invoice (unique constraints).
  - `listing_fee_chargebacks_guarded`: only from a lost dispute, and immutable.
  - `ends_on` is the application's: the day of the chargeback, never before the period's
    start. `pmtp_listing_fee_period_live` clamps it into the period in any case.
- **The deferred constraint triggers `listing_fee_chargebacks_reversed`** on chargebacks
  and on invoices. A paid invoice with a chargeback must have its `listing_fee_paid`
  posting reversed by commit. The check locks the invoice `FOR NO KEY UPDATE`: two
  transactions each blind to the other's write are ordered on the invoice row, and the
  second sees the first.
- **`listing_fee_periods_no_overlap` moved.** It was an exclusion constraint on the full
  `daterange`. It is now a check in `pmtp_listing_fee_periods_guard` over the ranges each
  period still covers, so a chargeback frees the dates it took back. It keeps the same
  constraint name and SQLSTATE 23P01, so the slice 3 tests that name it still apply.
  - **Why the change:** with the exclusion constraint, a listing charged back mid-period
    could never be invoiced for the rest of that month.
  - **What still prevents overlap under concurrency:** `listing_fee_invoices_one_open`
    (one open invoice per listing), as before.
- **Standing.**
  - It reads live coverage.
  - Any chargeback for the listing forfeits a response window.
- **`listing_fee_payment_events`** accepts `dispute.*` types, the outcomes
  `disputed` and `charged_back`, and the new reconciliation reasons.
- **`fee_reconciliation_runs`, `fee_reconciliation_items` and
  `fee_reconciliation_resolutions`.**
  - Each is append-only, 0A000.
  - A run is unique by its result digest (`fee_reconciliation_runs_once_per_result`).
  - An item takes one resolution (`fee_reconciliation_resolutions_once`), and never a
    matched one (`fee_reconciliation_resolutions_open_item`).
- **`listing_fee_reminders`** (append-only, one per period),
  `pmtp_listing_fee_periods_ending`, and the four notice kinds.
- **`down()`** refuses while any fee notice or dispute event exists, rather than lose
  records.

**Fresh database:** the integration and e2e global setups rebuild from every migration on
each run, and `migrations.spec.ts` passes.

**Populated database:** a temporary spec, deleted after the run and not committed:

1. built slice 5 rows: one fee, one listing invoiced, paid and published, and one with an
   unpaid invoice;
2. reverted both migrations and counted;
3. applied them again and counted;
4. charged back the paid listing and ran the lapse job.

Slice 6's own code wrote two fee notices while building the world. Slice 5 rows would not
hold them, so the spec removed them first, with triggers off for that one statement.

```
BEFORE {"listings":2,"published":1,"fees":1,"invoices":2,"periods":1,"events":1,"postings":1,"audit":99} paid unpaid
DOWN [] {...the same counts}
DOWN standing paid unpaid
UP ["ListingFeeBillingCurrency1796480000000","ListingFeeDisputes1796490000000"] {...the same counts}
AFTER chargeback unpaid {"job":"listing-fee-lapse","outcome":"succeeded","examined":1,"affected":1}
DOWN with a chargeback: check constraint "listing_fee_payment_events_type_valid" ... is violated by some row
```

### FEE-019 and INV-D8: concurrency

| Case                                                                                                                                                                                                                                                                       | Proves           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| **Payment commits first, forced.** The chargeback is held after reading the invoice unpaid. It is refused at its commit by `listing_fee_chargebacks_reversed`, runs again, and reverses the payment                                                                        | FEE-019, INV-B6  |
| **Chargeback commits first, forced.** The payment is held before it reads. It finds the chargeback, then pays and reverses in one transaction                                                                                                                              | FEE-019, INV-B6  |
| **Forced at commit, each blind to the other.** Raw transactions write a payment, and a chargeback with no reversal. The second to commit waits on the invoice row in the deferred check, then is refused                                                                   | The check's lock |
| **Ten rounds, free-running and staggered.** Every invoice ends paid, charged back once and reversed once, with its money at zero                                                                                                                                           | FEE-019, INV-B6  |
| **Publication commits first, forced.** The listing is published, hidden the moment the chargeback commits, then lapsed as `fee_lapsed`                                                                                                                                     | INV-D8           |
| **Chargeback written first, forced.** The chargeback is held after its insert, and the publication waits on the listing row (the chargeback's foreign key). It is then refused `PUBLISH_GATE_FAILED` with `fee_paid`                                                       | INV-D8           |
| **The database on its own refuses:** a charged-back paid invoice with no reversal; a chargeback of a dispute not lost; a decided dispute decided again; any edit or deletion; a period overlapping what another still covers. It accepts one over dates a chargeback freed | The guards       |

Locks considered and not kept, because no test could show they changed an outcome:

- **A per-listing advisory lock** in the chargeback guard and the publish trigger:
  - a publication that commits before a chargeback is the normal lapse path, whichever
    order;
  - the chargeback's foreign key to `listings` already orders it against a publication
    holding the row.
- **A per-listing period lock:** overlap under concurrency rests on
  `listing_fee_invoices_one_open`, so two grants for one listing never run at once.

### Negative controls: the mutation run

The specs ran unchanged against a disposable database, once per mutation:

- the chargebacks spec;
- with it, the standing, periods or reconciliation spec, wherever the guard touches them.

A throwaway global setup ran the normal migration rebuild, then removed one guard, and
printed the remaining triggers. A check inside a function was removed by rewriting the
function's `pg_get_functiondef`. The setup, its config and the database were deleted
afterwards; none of them is committed.

| Removed                                                                                           | Specs                 | Exit | Result                   | What failed                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------- | --------------------- | ---- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nothing                                                                                           | all four              | 0    | 50 passed                |                                                                                                                                                                            |
| Both `listing_fee_chargebacks_reversed` triggers                                                  | chargebacks           | 1    | **3 failed**, 15 passed  | Payment-first forced: the payment was left unreversed (`listing_fee_paid` with no `reversal`). Forced at commit: nobody waited. The raw unreversed chargeback was accepted |
| The check's `FOR NO KEY UPDATE` alone                                                             | chargebacks           | 1    | **1 failed**, 17 passed  | Forced at commit: "no backend ever waited on the held lock", so both blind transactions committed                                                                          |
| Live coverage and forfeiture in standing (a chargeback ignored)                                   | chargebacks, standing | 1    | **10 failed**, 15 passed | Every case that expects a charged-back listing hidden, lapsed, refused or `unpaid`                                                                                         |
| Forfeiture of the response window alone                                                           | chargebacks, standing | 1    | **1 failed**, 24 passed  | A charged-back listing in its window stayed `response_window`                                                                                                              |
| The overlap check made to compare full periods, not live ones                                     | chargebacks, periods  | 1    | **2 failed**, 32 passed  | A charged-back listing could not be paid again ("two periods of one listing never cover the same date"); the raw period over freed dates was refused                       |
| The overlap check removed                                                                         | chargebacks, periods  | 1    | **2 failed**, 32 passed  | Slice 3's "a later invoice for an overlapping period cannot be paid", and the raw overlapping period, were both accepted                                                   |
| `listing_fee_chargebacks_guarded`                                                                 | chargebacks           | 1    | **2 failed**, 16 passed  | A chargeback of an open dispute, and edits and deletions, were accepted                                                                                                    |
| `listing_fee_disputes_guarded`                                                                    | chargebacks           | 1    | **2 failed**, 16 passed  | A decided dispute was decided again, and edits and deletions were accepted                                                                                                 |
| Every reconciliation append-only trigger and `fee_reconciliation_resolutions_open_item`, together | reconciliation        | 1    | **1 failed**, 8 passed   | An `UPDATE` of a run was accepted                                                                                                                                          |
| `fee_reconciliation_runs_append_only` alone                                                       | reconciliation        | 1    | **1 failed**, 8 passed   | The same                                                                                                                                                                   |
| `fee_reconciliation_items_append_only` alone                                                      | reconciliation        | 1    | **1 failed**, 8 passed   | An `UPDATE` of an item was accepted                                                                                                                                        |
| `fee_reconciliation_resolutions_append_only` alone                                                | reconciliation        | 1    | **1 failed**, 8 passed   | An `UPDATE` of a resolution was accepted                                                                                                                                   |
| `fee_reconciliation_resolutions_open_item` alone                                                  | reconciliation        | 1    | **1 failed**, 8 passed   | A raw resolution of a matched item was accepted                                                                                                                            |
| `fee_reconciliation_runs_once_per_result`                                                         | reconciliation        | 1    | **1 failed**, 8 passed   | Two runs at once recorded two runs for one result                                                                                                                          |

Results a reviewer should know:

- **The mutation run found a guard no test proved.** With
  `fee_reconciliation_resolutions_open_item` removed alone, all 9 reconciliation tests
  passed at first, because the use case refuses a matched item before the database sees
  it. A raw resolution of a matched item was added to the database-alone test. After
  that, the mutation fails it and the unmutated run passes (9 of 9).
- **With the reversal check removed, the free-running ten rounds still pass.** Their
  window is a few statements wide. The forced tests are what fail without it.
- **The billing-currency migration's per-intent lock was not mutated separately.**
  Slice 5's forced first-fee tests exercise it, now keyed by intent, and pass. Slice 5's
  mutation run removed the same lock under its per-currency key.
- **The sweep fix has its own negative control.** The old sweep, with its batch set to 3,
  fails the new test: 3 examined, 0 affected, against 11 and 4.

### INV-B6: the zero-sum run, for fee payments

The test sums the whole ledger after:

- four fee payments;
- a payment of the wrong amount and a second payment of a paid invoice, both queued for
  finance and posting nothing;
- a chargeback and its reversal;
- a dispute opened and then won.

The results:

- the ledger is ten GHS lines summing to 0;
- no posting is unbalanced;
- revenue is three fees;
- the trial balance job runs as it is scheduled and raises nothing: 5 postings examined,
  0 affected.

**The prompt's "a conversion" is not in the run.** The product owner settled on
2026-12-13 that "no conversion and no FX rate enters an invoice or the ledger". A
conversion therefore has no place in a fee's ledger. The prompt was written before that
answer, and the answer is followed.

### PAY-050 to PAY-054: reconciliation and disputes

- **Reconciliation (PAY-050, PAY-051).** A run compares two sides for one UTC date: the
  verified `payment.succeeded` and `dispute.lost` events the platform recorded, and the
  provider's `settlementReport`.
  - Each line becomes an item: matched, mismatched, missing or unexpected, with both
    amounts.
  - The run's digest covers provider, date and lines. A rerun with an identical result
    returns the first run with `replayed` true and writes nothing.
  - Two runs at once record one.
  - Nothing in a run moves money.
- **The finance queue (PAY-052).** It lists open items, oldest first, with the days each
  has waited.
  - An item waiting `FEE_RECONCILIATION_ALERT_DAYS` (3) raises one finance alert.
  - A resolution is recorded once, beside the item.
  - Money that paid nothing (PAY-020) joins the queue as it arrives.
- **Disputes (PAY-053, PAY-054).** Every `dispute.*` event is claimed:
  - `opened` alerts finance;
  - `won` closes the dispute and moves nothing;
  - `lost` is FEE-019's chargeback;
  - a dispute of an unknown, voided or mismatched payment is queued for finance.

  Evidence is assembled by the server from stored records only, and the request carries
  only a note. The record is:
  - the invoice as issued;
  - its schedule entry;
  - the provider events;
  - the ledger postings;
  - the period.

  It is canonically digested, stored once and handed to the gateway's
  `submitDisputeEvidence`. The sandbox records the submission and decides nothing.

### MSG-012 to MSG-020: notices

Organization notices go through the outbox for four events:

- an invoice issued;
- an invoice paid;
- a period ending within `LISTING_FEE_REMINDER_DAYS` (7) with nothing following it, sent
  once per period;
- a chargeback.

A lapse is told by phase 3's `listing_withdrawn` notice, as in slice 5.

The nine requirement statements are not in this repository. Mapping them onto four
notices would be a guess, so the range is one matrix row, `in-progress` until
`SRS-PMTP-001` supplies the text.

### The eligibility sweep (PROP-022, INV-D3)

**The bug.** `ListingEligibilitySweep` read the oldest 200 published listings on every
run. A listing that stays eligible stays in that batch, so past 200 the rest were never
swept.

**The fix.** It now walks the whole published catalogue by a keyset cursor on
(`published_at`, `id`), in pages of `LISTING_ELIGIBILITY_SWEEP_BATCH` (200), each page in
its own transaction.

**The test** uses a page of three:

- seven of the owner's listings, which stay eligible, are published first;
- then four of the agency's, listed under a licence approval that runs out by date, with
  no event announcing it;
- one run examines 11 and withdraws 4;
- the next examines 7 and withdraws 0.

### Existing tests changed

Each change follows the product owner's FEE-018 answer. None loosens an assertion about
what is refused.

- **`listing-fee-publication.spec.ts`:**
  - **"owes only the fee for its own intent and the currency it is priced in"** is now
    "owes the fee for its own intent whatever currency it is priced in, and none for
    another intent". Before, a rent priced in USD owed nothing under a GHS fee. Now it is
    refused publication with `fee_paid`, invoiced in GHS, paid and published.
  - **The first-fee race.** It used a new currency each round to get a fresh first fee;
    each round now empties the schedule with `TRUNCATE` instead. The race is unchanged.
  - **The forced fee-lock test.**
    - Its two endings used first fees in USD and EUR. It now runs the rollback first,
      leaving the schedule empty for the commit, with the clock advanced a second
      between them.
    - Both endings are still asserted.
  - **The third forced test** schedules in the billing currency.
- **`listing-fees.spec.ts`:** the invoice case's second fee in USD is removed, since it
  would now be refused. A case was added: "is scheduled in the platform's billing
  currency and no other".
- **`fee-rules.spec.ts`:** the per-currency lookup case is now "is chosen by intent
  alone, in the entry's own currency".
- **`fee-reconciliation.spec.ts`:** strengthened during the mutation run (see above).

### Recorded output

The new specs were run three times in a row against a freshly built test database on
2026-12-14, after the last code change:

The nine fee specs: chargebacks, standing, reconciliation, notices, collection-off, the
sweep, publication, the schedule and periods. Each run passed 96 of 96. The free races
print their own tallies:

| Run | Payment against chargeback, 10 rounds  | Lapse against renewal, 20 races | First fee against publications, 5 rounds              |
| --- | -------------------------------------- | ------------------------------- | ----------------------------------------------------- |
| 1   | reversed by chargeback 5, by payment 5 | renewal first 12, lapse first 8 | fee scheduled 3, refused 2; publications 6, refused 9 |
| 2   | reversed by chargeback 5, by payment 5 | renewal first 11, lapse first 9 | fee scheduled 2, refused 3; publications 9, refused 6 |
| 3   | reversed by chargeback 5, by payment 5 | renewal first 12, lapse first 8 | fee scheduled 2, refused 3; publications 9, refused 6 |

**The payment-against-chargeback rounds alternate which side starts 40 ms ahead,** so the
5 and 5 is by construction. With no stagger, every round fell the same way. Both orders
are proven by the forced tests, which hold one transaction and observe the other waiting
in `pg_stat_activity`.

### Decisions a reviewer might make differently

Each is reversible.

- **A chargeback ends the period on the day it arrives,** in the property's calendar, and
  never before the period's start. A chargeback of a period already over takes nothing
  current back.
- **Any chargeback forfeits a response window.** A listing whose payment was taken back
  stands as any unpaid listing does.
- **A chargeback that arrives before its payment.** It is recorded against the issued
  invoice. The payment, when it arrives, pays the invoice and is reversed in the same
  transaction.
- **A dispute lost after one won** is recorded, alerted, and moves nothing.
- **Reconciliation compares by UTC date,** because the provider settles by UTC date. It
  is not idempotency-keyed: it is re-runnable by design, and a rerun returns the first
  run.
- **The sandbox dispute route is finance's,** not the organization's. In production the
  provider reports disputes. In the sandbox someone must, and it moves money back.

### For the product owner

- **A period charged back while a renewal is already paid.**
  - The dates from the chargeback to the renewal's start are unpaid, and the listing
    lapses.
  - Those dates cannot be invoiced: the next invoice follows the last paid period, which
    is the renewal, and is refused as too far ahead. The listing returns when the renewal
    starts.
  - Should those dates be invoiceable?

### Not done in this slice

- **Starvation like the sweep's, not asked for and not fixed:**
  - `ListingExpiryJob` re-reads warned listings in batches of 200;
  - the lapse and billing jobs take batches of 200; a billing job's refused listings
    could stay at the head of its batch.

  Each wants the same cursor.

- **MSG-012 to MSG-020** stay `in-progress` until their text exists.
- **FEE-013, PAY-055 and PAY-056** are untouched.

### Verification

`pnpm verify` on 2026-12-14, its exit code read from the shell: **0**.

| Suite       | Files | Tests |
| ----------- | ----- | ----- |
| unit        | 65    | 1965  |
| integration | 52    | 944   |
| e2e         | 31    | 309   |
| realtime    | 2     | 6     |

Two earlier full runs on this branch failed:

- **The first exited 1, in the format check:** `identity-harness.ts`. Fixed with
  Prettier.
- **The second exited 1, in one integration test outside this slice.**
  - The test: `stay-postings.spec.ts` "settles under the terms in force at the capture",
    on the dormant guest-payment path.
  - What failed: two `commission_accrued` postings came back in the opposite order.
  - Why: the test orders them by `recorded_at`. That value comes from the injected
    clock, which nothing advances between the two postings, so the order of a tie is
    undefined.
  - It passed alone three times in a row, and in the next full run.
  - Nothing in this slice touches the ledger, bookings or that spec. It is recorded here
    and not changed, since changing it is outside the slice. Advancing the clock before
    the second stay would remove the tie.

### Slice boundary handoff

- **Branch:** `feat/fees-reconciliation-disputes`, from main at `cecba68`. One pull
  request. It carries:
  - **two migrations:** `ListingFeeBillingCurrency1796480000000` and
    `ListingFeeDisputes1796490000000`;
  - **a contract change**, described above, including the change in what a fee's currency
    means;
  - **the ADR-0010 amendment,** with no status change.
- **Next:** phase 7 has left:
  - MSG-012 to MSG-020 (waiting on text);
  - FEE-013;
  - PAY-055 and PAY-056.
- **Left alone:** the viewings `40P01` under TRK-008, as instructed.

## Listing-fees slice 7 evidence: the earliest uncovered dates, four fixes, 2026-12-14

Prompt: the slice 7 instruction of 2026-12-14, which also closes phase 7 (see the
close-out below).

- **Requirement `verified`:** FEE-021, new and `[DERIVED]` from ADR-0010.
- **Rows updated:**
  - FEE-004, FEE-008, FEE-011, FEE-012 and FEE-019;
  - PROP-016;
  - INV-B12 and INV-D8.
- **Fixes:**
  1. the `one_open` coupling, written down;
  2. the one-page jobs;
  3. the flaky posting test;
  4. `down()` refusing by name.

### The product owner's answer

Recorded in ADR-0010 under "Settled after acceptance", dated 2026-12-14, in its own
commit (`3f8986c`) before any code. No ADR status changed.

**A listing is invoiced for the earliest dates it does not currently cover,** not for the
dates after its last period. This answers slice 6's report: a period charged back while
the next one is already paid left dates in the middle that nothing could bill, and the
listing sat down until the next period arrived on its own.

**A replacement invoice costs the full monthly fee. There is no pro-rating.**

- This is intended, not a defect.
- Only the period may be shorter than a month. The charge is never a part-month charge.
- Pro-rating, if it is ever wanted, is a new stored field. It is not a reinterpretation
  of invoices already issued, the same way tax was (FEE-014).

**The rule (`nextPeriod`, `paidTooFarAhead` in `fee-rules.ts`):**

- **Start:** where the cover running unbroken from today ends, or today if nothing
  covers today.
- **End:** a month after the start, or the start of the next covered range if that
  comes sooner.
- **Refused** while the cover from today runs unbroken more than a month ahead, as
  before.
- **What counts as cover:** a paid period's live range after any chargeback
  (`pmtp_listing_fee_period_live`). An unpaid invoice covers nothing.
- **For a listing paid without a gap** this gives the same dates as before. The 25
  earlier cases in `fee-rules.spec.ts` keep their expectations.
- **Later, on 2026-12-15:** an overdue listing's days before its payment are not
  invoiced, on purpose, and must stay so if this rule changes. The reason is under "Why
  an overdue listing's days are not invoiced", in "Listing fees pause while fee
  collection is off" below.

**An unpaid renewal when a chargeback uncovers earlier dates.** The renewal invoice is
for later dates, so it is voided and replaced by an invoice from the chargeback's day.
This uses slice 3's existing replacement path. A payment of the voided renewal that still
arrives is recorded and goes to reconciliation (PAY-020). It grants nothing.

### The proof the product owner asked for

`listing-fee-chargebacks.spec.ts`, "invoices the earliest dates nothing covers (FEE-021)",
first case:

1. **Setup:**
   - March is paid, `[2027-03-14, 2027-04-14)`;
   - the April renewal is paid, `[2027-04-14, 2027-05-14)`;
   - on 2027-04-05 March's payment is charged back.
2. **The chargeback:** the listing is hidden at once and lapses as `fee_lapsed`.
3. **The gap invoice:** `[2027-04-05, 2027-04-14)`, nine days, at the full
   15000 minor units (150.00 GHS). It names the same schedule entry as April.
4. **Payment:** the invoice is paid in the sandbox, and the listing's standing is `paid`.
5. **Back through the gate at once:** the listing is published through the gate and
   answers the public read.
6. **Nothing more to bill:** a further invoice is refused
   `LISTING_FEE_INVOICE_STATE_INVALID`, since the cover now runs unbroken to 2027-05-14.
7. **The live ranges are back to back, with no overlap:**
   - `[2027-03-14,2027-04-05)`;
   - `[2027-04-05,2027-04-14)`;
   - `[2027-04-14,2027-05-14)`.

   The pairwise overlap count over live ranges is 0.

8. **The renewal follows:** on 2027-04-14 the listing is still paid and public, and the
   next invoice is `[2027-05-14, 2027-06-14)`.

**The other four cases:**

- **An unpaid renewal is replaced.** The gap invoice is `[2027-04-05, 2027-05-05)` and
  the renewal is voided. The renewal's late payment comes back with outcome
  `reconciliation` and one reconciliation item. The next invoice is
  `[2027-05-05, 2027-06-05)`.
- **A period charged back on its own first day** is invoiced again from that day,
  `[2027-03-14, 2027-04-14)`, and paid. The live ranges are `empty` and
  `[2027-03-14,2027-04-14)`.
- **A renewal charged back before it began** is invoiced again from the day it would have
  begun.
- **A raw invoice for dates a paid period covers** is refused by the database with 23P01
  `listing_fee_invoices_one_per_period`.

`fee-rules.spec.ts` adds 6 cases for the rule, 31 in all:

- the gap before a paid period;
- the gap from today, never dates already past;
- a whole month when the next period is further off;
- the first of several gaps;
- a gap inside the month however far the cover runs beyond it;
- still refused while the cover runs unbroken past a month.

**Negative controls:**

- **On slice 6's rule** (`fee-rules.ts`, `fee-invoice.use-cases.ts` and
  `fee-standing.use-cases.ts` from `origin/main`, schema as this slice), the first case
  fails with "The listing is paid until 2027-05-14. Its next period is invoiced once less
  than a month remains". That is the gap slice 6 reported. The other four pass there:
  slice 6's rule already started from the live cover when nothing later was paid.
- **On slice 6's schema** (this slice's rule, the new migration unregistered):
  - the first-day and before-start cases fail on
    `duplicate key ... listing_fee_invoices_one_per_period`;
  - the raw invoice over covered dates is accepted.

### Why a migration: `ListingFeeInvoiceCover1796500000000`

`listing_fee_invoices_one_per_period` was a unique index on `(listing_id, period_start)`
over invoices not void. It cannot see a chargeback, so it was wrong both ways:

- **It refused two invoices the answer requires.** A period charged back on its first
  day starts its replacement on the same day as the charged-back invoice. So does a
  renewal charged back before it began.
- **It let through what it was there to stop:** an invoice for dates a paid period still
  covers, if it started on another day.

It is now a `BEFORE INSERT` trigger check with the same name and SQLSTATE 23P01. It
refuses an invoice, not void, for dates another invoice of the listing still covers:

- an issued invoice covers its whole period;
- a paid one covers its live range after any chargeback;
- a void one covers nothing.

An index on `(listing_id, period_start)` replaces the unique index's lookup. `down()`
refuses, naming itself, while a listing holds two invoices, not void, starting on one
day. The unique index could not be rebuilt over them.

**Its safety rests on `listing_fee_invoices_one_open`,** as `no_overlap`'s does (fix 1
below).

**Mutation runs.** Each mutation was applied to the migration file, the chargebacks,
periods and listing-fees specs were run (58 tests), and the file was then restored and
compared byte for byte.

| Mutation                                                   | Fails | Which                                                                                                                                                                                                                     |
| ---------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The check made a no-op (`IF false AND ...`)                | 3     | the raw invoice over covered dates; the two overlap tests whose setup asserts this refusal first                                                                                                                          |
| The check blind to chargebacks (each invoice's full dates) | 7     | 6 by the check's own refusal: slice 6's "stays invoiceable from today", the four FEE-021 cases that re-invoice charged-back dates, and the period-overlap test's re-invoice; 1 hook timeout in the run that followed them |

### Fix 1: the coupling behind the overlap guards

`listing_fee_periods_no_overlap` (slice 6) and now `listing_fee_invoices_one_per_period`
are trigger checks that take no lock. They are concurrency-safe only because
`listing_fee_invoices_one_open` keeps one unpaid invoice per listing:

- two period grants for one listing never run at once;
- a second invoice insert waits on the first's index entry.

There is deliberately no concurrent overlap test, because under `one_open` the race
cannot be set up. If `one_open` is relaxed, say to let an organization pay two months up
front, both checks become unsafe and no test fails.

Written where it will be seen, with no migration added for it:

- **`docs/architecture/invariants.md`, under INV-B:** "A coupling to read before changing
  `listing_fee_invoices_one_open`". It says what to do first: lock both checks, and add
  the concurrent test.
- **The slice 3 migration `1796460000000-ListingFees`:**
  - a "READ THIS BEFORE CHANGING `listing_fee_invoices_one_open`" paragraph in its
    header;
  - a one-line pointer above the index.

  Comments only: `git diff` shows no SQL line changed. The new migration's header says
  the same.

### Fix 2: the one-page jobs

`ListingExpiryJob`, `ListingFeeLapseJob` and `ListingFeeBillingJob` each read one page of
200 a run. Each now walks every page by a keyset cursor, as the eligibility sweep does
since slice 6:

- **Expiry:** on `(expires_at, id)`, one transaction per page, `SKIP LOCKED` as before.
- **Lapse and billing:** on listing id, through the new 3-argument
  `pmtp_listings_fee_lapsed(at, after, limit)` and
  `pmtp_listings_fee_uninvoiced(at, after, limit)` (migration
  `ListingFeeJobCursors1796510000000`). Its `down()` restores the 2-argument bodies,
  compared line for line with `1796480000000`.
- **Page size:** `LISTING_JOB_BATCH`, default 200, at most 5000, in `.env.example`.

**Billing was the one that mattered.** A listing billing could not invoice, and that was
not yet withdrawn, stayed at the head of the page. Past a page of those nothing was
invoiced, so the fee was never asked for.

`listing-job-pages.spec.ts` boots with a page of 3 and builds catalogues larger than
that. The one-page code was run with its batch set to 3, from `origin/main`, with the
cursor migration unregistered.

| Job     | Case                                                           | One-page code (expected → got)                  | This slice                                                          |
| ------- | -------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------- |
| Expiry  | 4 due a warning, then 3 more behind them, then 4 due to expire | examined 4, affected 4 → examined 3, affected 3 | 4/4, then 7 examined 3 warned, then 7 examined 4 expired; 7 notices |
| Billing | 7 listings in a first fee's response window                    | examined 7, affected 7 → examined 3, affected 3 | 7/7, 7 invoices issued by the system; rerun 0/0                     |
| Lapse   | 7 listings whose window ended unpaid                           | examined 7, affected 7 → examined 3, affected 3 | 7/7, all withdrawn `fee_lapsed`; rerun 0/0                          |

Each case fails on the one-page code at its first run, and all 3 pass on this slice.

### Fix 3: the flaky posting test

`stay-postings.spec.ts`, "settles under the terms in force at the capture", is on the
switched-off guest-payment path.

- **The cause:** it ordered two `commission_accrued` postings by `recorded_at` alone.
  Both carry the fixed clock's instant, so the tie came back in either order.
- **The fix is in the test's ordering only:**
  `ORDER BY p.recorded_at, b.created_at, b.id`, joined to the bookings. The two stays are
  made a minute apart, so the first stay's commission reads first. No product code
  changed.
- **Settled:** 30 consecutive runs of the spec with the tie-break, each 8 of 8 passed.
- **The original ordering, run alone:** 30 of 30 runs pass. The flake does not reproduce in
  isolation, so the loop above cannot by itself show that the flake is gone. Slice 6 saw
  the test fail in a full run and pass alone three times in a row.
- **What does show the cause:** a one-off print, not committed, from the original spec:

  ```
  TIE [{"recorded_at":"2027-03-01T09:02:30.000Z","booking_created":"2027-03-01T09:01:30.000Z","version":1},
       {"recorded_at":"2027-03-01T09:02:30.000Z","booking_created":"2027-03-01T09:02:30.000Z","version":2}]
  ```

  The two postings share one `recorded_at`, so `ORDER BY recorded_at` leaves their order
  to the plan. Their bookings were created a minute apart, so the new tie-break orders
  them by those bookings, whatever the plan. A test that sometimes fails is worse than
  one that always does.

### Fix 4: `down()` with a chargeback present

`ListingFeeDisputes1796490000000.down()` now refuses first, with SQLSTATE 55000 and a
message naming the migration and what it holds. For example: "Cannot revert
ListingFeeDisputes1796490000000 while it holds records the earlier schema cannot: 1
chargeback(s), 1 dispute(s), ... Records are never dropped or rewritten to revert a
migration; revert on a database without them."

- **What it counts:** chargebacks, disputes, dispute events, fee notices, and
  reconciliation runs and items.
- **The refusal itself is unchanged.** It only says why now.
- **The test** ("will not revert its migration while a chargeback exists, and says why
  rather than failing a check") rolls back whatever it does.
  - Run against `origin/main`'s `down()`, it fails. The message received is `check
constraint "listing_fee_payment_events_type_valid" of relation
"listing_fee_payment_events" is violated by some row`.
- **A correction to the instruction's premise:** before this slice, `down()` refused a
  fee notice the same raw way, through `organization_notices_kind_valid`. It did not
  refuse clearly. It does now, as one of the counts.
- **`up()` is untouched.** The hunk starts at `down()`.
- **The new `ListingFeeInvoiceCover1796500000000.down()`** refuses by name in the same
  way. It is asserted in the first-day chargeback case.

#### Why `down()` was edited in place: an allowed exception to forward-only

This was the product owner's direction of 2026-12-14. The next session should read it
before treating this edit as precedent for anything else.

**What the rule protects.** CLAUDE.md says a migration that has shipped is never edited.
The rule exists because a shipped `up()` has already run on databases nobody here can
reach. Editing it would leave those databases with a schema no file describes, and a
fresh database built from the edited file would differ from them.

**Why `down()` is different.** It has not run anywhere that matters. It runs only:

- in the test rebuild;
- in the populated-database check;
- when a developer reverts their own database by hand with `pnpm db:revert`, the
  development-only path its comment names.

Editing it changes no schema that exists anywhere. A new migration could not reach it
anyway: `down()` belongs to its own migration, and a later migration cannot change how
an earlier one reverts.

**Why this edit is safe to make.** It adds a refusal before the existing statements. It
writes nothing, and it refuses exactly the databases the old `down()` already failed on.
The only difference is that it says why.

**The limits of the exception:**

- it covers `down()` only, never `up()`;
- it covers only changes that refuse more clearly or refuse earlier;
- a `down()` change that alters what a successful revert does to a schema is not covered.

The comment added to `ListingFees1796460000000` sits outside both methods and changes no
SQL, so it falls under none of this.

### Existing tests changed

None was loosened. No assertion was removed or weakened.

- **`fee-rules.spec.ts`:** `nextPeriod` and `paidTooFarAhead` take the covered ranges
  instead of the last paid end. Each old case is translated with a helper, `paidTo(end)`,
  a month ending there. Every expected value is as it was.
  - One input needed two ranges: "paid to 15 April" on 14 March is two months back to
    back, since one month ending 15 April does not cover 14 March.
  - A comment in the spec records the change.
- **Two overlap tests now get around the new check in their setup:**
  - which: `listing-fee-chargebacks.spec.ts` "still refuses a period overlapping what
    another still covers, but not the dates a chargeback took away", and
    `listing-fee-periods.spec.ts`'s `overlappingInvoice` helper behind "by
    `listing_fee_periods_no_overlap`";
  - why: each builds an overlapping invoice on purpose, to prove the period guard behind
    it;
  - how: each now first asserts that the new check refuses that invoice (23P01
    `listing_fee_invoices_one_per_period`). It then inserts it with that one trigger
    disabled, inside one transaction;
  - the period guard's assertions are unchanged.
- **`stay-postings.spec.ts`:** the tie-break above.

### Migrations

**Fresh database:** the integration and e2e global setups rebuild from every migration on
each run, and `migrations.spec.ts` passes.

**Populated database:** a temporary spec, deleted after the run and not committed. It:

1. built four published listings under a fee:
   - one paid;
   - one invoiced and unpaid;
   - one paid with its renewal paid;
   - one not yet invoiced;
2. reverted both slice 7 migrations, counted, and read the schema;
3. applied them again, counted, and read the schema again;
4. ran the billing and lapse jobs;
5. charged back the renewed listing's first period mid-month, then billed and paid the
   gap.

```
BEFORE {"listings":4,"published":4,"invoices":4,"paid":3,"periods":3,"postings":3,"chargebacks":0,"audit":123} {"unique_index":0,"trigger":1,"job_functions":"p_at, p_after, p_limit (x2)"}
DOWN   {...the same counts} {"unique_index":1,"trigger":0,"job_functions":"p_at, p_limit (x2)"}
UP     {...the same counts} {"unique_index":0,"trigger":1,"job_functions":"p_at, p_after, p_limit (x2)"}
JOBS   billing examined 1 affected 1; lapse examined 0 affected 0
GAP    2027-04-05 2027-04-14 15000 [2027-03-14,2027-04-05) [2027-04-05,2027-04-14) [2027-04-14,2027-05-14)
AFTER  {"listings":4,"published":4,"invoices":6,"paid":4,"periods":4,"postings":5,"chargebacks":1,"audit":128}
```

### Contract change for the frontend

There is no new type, field, route or error code. Descriptions change, because what a
period means has changed:

- **`ListingFeePeriodView`:** was "one month of a listing". It is now usually one month,
  and shorter when it bills dates a chargeback left before a period already paid, at
  the full monthly fee.
- **`ListingFeeInvoiceStatus.Void`:** also replaced when a chargeback uncovers earlier
  dates.
- **`LISTING_FEE_INVOICE_OPEN`:** now "for the dates it would be invoiced for now".
- **`POST /listings/{listingId}/fee-invoices`:** its description and 409 text, in
  OpenAPI and Postman, which were regenerated (7 lines each).

A screen that assumed an invoice is always a month long must not.

### Decisions a reviewer might make differently

Each is reversible.

- **An unpaid renewal is voided, not kept,** when a chargeback uncovers earlier dates.
  The alternative was to bill the gap and keep the renewal open too, but that needs two
  unpaid invoices per listing, which is exactly what `one_open` forbids.
- **A gap starting today is billed from today.** Dates already past are never billed,
  as before.
- **`LISTING_JOB_BATCH` is one setting for the three jobs.** The sweep keeps its own,
  `LISTING_ELIGIBILITY_SWEEP_BATCH`.

### Not done in this slice

Nothing asked for. The phase 7 items still open are in the close-out below.

### Verification

`pnpm verify` on 2026-12-14, its exit code read from the shell: **0**, on the first full
run.

| Suite       | Files | Tests |
| ----------- | ----- | ----- |
| unit        | 65    | 1971  |
| integration | 53    | 953   |
| e2e         | 31    | 309   |
| realtime    | 2     | 6     |

The unit suite grew by 6 tests (the FEE-021 cases). Integration grew by 1 file and 9
tests: the 3 job-page cases, 5 FEE-021 cases, and the `down()` refusal.

### Slice boundary handoff

- **Branch:** `feat/fees-earliest-uncovered-and-phase-close`, from main at `91610ea`. One
  pull request. It carries:
  - **two migrations:** `ListingFeeInvoiceCover1796500000000` and
    `ListingFeeJobCursors1796510000000`;
  - **edits to two merged migrations that no release carries** (v0.5.0 predates both).
    The `down()` edit is the allowed exception recorded under fix 4:
    - a comment in `ListingFees1796460000000`;
    - `down()` only in `ListingFeeDisputes1796490000000`.

    `up()` SQL is unchanged in both;

  - **a contract change in description only,** above;
  - **the ADR-0010 amendment,** with no status change.
- **Left alone:** the viewings `40P01` under TRK-008, and
  `feat/payouts-approval-execution`, as instructed.

## Phase 7 close-out, 2026-12-14

Phase 7 is closed as far as this repository allows. It is not closed in full:
three requirements are `in-progress` and two inside its scope are not built.
They are listed below with what each lacks. None is marked to make the phase
close.

### What phase 7 delivered

ADR-0010 redirected the phase on 2026-12-10. The platform takes no payment for
stays:

- **Guests reserve for free**, and the listing organization accepts or declines.
- **Owners and agencies pay a monthly listing fee per listing,** set by platform
  administrators.
- **The guest-money code is kept, switched off** behind `FEATURE_GUEST_PAYMENTS`, and
  its tests still run.

### Built and proven (`verified`)

| Family     | Rows                                                                                                                               | Evidence                                                    |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| FEE        | FEE-001 to FEE-012, FEE-014 to FEE-021 (20)                                                                                        | slices 3, 5, 6 and 7 above; each row names its tests        |
| PAY        | PAY-002, PAY-003, PAY-006, PAY-008 to PAY-011, PAY-014 to PAY-018, PAY-020 to PAY-022, PAY-024 to PAY-031, PAY-050 to PAY-054 (28) | slices 1 to 4b, then slices 3 and 6 for fee payments        |
| BOOK       | BOOK-039, BOOK-043 to BOOK-046 (5)                                                                                                 | listing-fees slice 2                                        |
| Invariants | INV-B1 to INV-B4, INV-B6, INV-B10 to INV-B12, INV-D8; INV-A1 to A3, A5, A7 re-proven on free reservations                          | `reservation-inventory.spec.ts`, and the slices named above |

Each of these rows in the traceability matrix names its implementation and its
tests. Slice 7 brought these rows up to date:

- FEE-004, FEE-008, FEE-011, FEE-012 and FEE-019;
- FEE-021, which is new;
- PROP-016, INV-B12 and INV-D8.

Every spec file that a FEE, PAY, MSG, INV-B or INV-D8 row names was checked
against the repository, and all of them exist. No PAY row needed a change. Each
database guard added in slices 3, 5, 6 and 7 has a mutation run recorded in the
section for the slice that added it.

### Withdrawn under ADR-0010 (`withdrawn`, code dormant, tests kept)

The platform does not hold, refund or pay out guests' money. The table lists 26
rows: 13 PAY, 9 BOOK and 4 INV-B.

| Family | Rows                                                                                         | Why                                                          |
| ------ | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| PAY    | PAY-001 (replaced by FEE-013), PAY-013, PAY-019, PAY-032 to PAY-035, PAY-038, PAY-039 (9)    | guest payment, refunds and commission                        |
| PAY    | PAY-044 to PAY-046, PAY-049 (4)                                                              | payouts; slice 5b stays unmerged                             |
| BOOK   | BOOK-019, BOOK-020, BOOK-028, BOOK-029, BOOK-031, BOOK-037, BOOK-040, BOOK-041, BOOK-042 (9) | confirmation by payment, and money owed on a booking         |
| INV-B  | INV-B5, INV-B7, INV-B8, INV-B9 (4)                                                           | a late guest payment, refunds, commission, payout separation |

### Not built, or not proven

**MSG-012 to MSG-020: `in-progress`, one row of nine.**

- **What is built:**
  - four fee notices through the outbox:
    - invoice issued;
    - invoice paid;
    - period ending, with one reminder per period;
    - charged back;
  - a lapse, told by the `listing_withdrawn` notice;
  - the reservation outcomes (BOOK-046).
- **What is tested:**
  - `listing-fee-notices.spec.ts`;
  - `listing-fee-chargebacks.spec.ts`;
  - `reservations.spec.ts` (BOOK-046).
- **What is missing: the nine requirement statements.** They are in `SRS-PMTP-001`,
  which this repository does not contain. The prompts paraphrase them only as:
  - "fee receipts and reservation notifications" (phase 7 prompt);
  - "the invoice issued, paid, expiring and lapsed" (slice 6).

  Without the text, which notice satisfies which ID, and whether any ID asks for
  something not built, such as a channel, a time limit or a voided-invoice notice,
  would be a guess. They are not reconstructed.

- **What would close it:**
  1. The nine statements, copied from `SRS-PMTP-001` into the matrix, one row per ID.
  2. Each row mapped to the notice and test that satisfy it, or marked `not-started`
     with a reason if nothing built does.
  3. Anything missing built and tested as its own slice.

**FEE-013: `in-progress`.**

- **The requirement:** "the platform collects listing fees only … no interface implies
  otherwise".
- **What is done:** the fee module states its boundary, and the custody-language scan
  in `pay-boundaries.spec.ts` passes over the OpenAPI document and the contracts.
- **What is missing:** the scan does not read the Postman collection or the text of
  any notice or email the platform sends. "No interface" is shown for two interfaces of
  four.
- **What would close it:**
  - extend the scan to those two;
  - a decision on whether the repository's own documents count. ADRs name custody in
    order to rule it out, so a plain scan of `docs/` would flag them.

**PAY-056: `in-progress`.**

- **The requirement:** "every monetary figure shown anywhere is derived from the
  ledger".
- **Its guest half** is proven and dormant.
- **For fees:**
  - an invoice and the fee standing show the invoice's stored figures, which FEE-004
    makes the source;
  - the receipt is checked against the ledger and refused on any disagreement
    (FEE-009).
- **What would close it:** a reading of PAY-056 for fees, which needs its text. Either
  the invoice snapshot counts, and it closes on the existing tests, or the shown figures
  must be read from the ledger, which is a new slice.

**PAY-023 and PAY-055: not built.**

- They lie inside the ranges the listing-fees prompt still requires (PAY-020 to PAY-031,
  PAY-050 to PAY-056).
- No document in this repository gives their text, so neither has a row. Each needs
  its statement before it can be built or withdrawn.

**PAY-004, PAY-005, PAY-007, PAY-012, PAY-036, PAY-037, PAY-040 to PAY-043, PAY-047 and
PAY-048: no row.**

- These 12 are on neither the prompt's required list nor its withdrawn list.
- Their text is not in the repository either. They may be guest money, and so
  withdrawn, or not. That cannot be told without their text.

### SRS-PMTP-001

- **It has not appeared.** `docs/requirements/` holds only:
  - `srs-reference.md`, the phase 0 index, unchanged since commit `04c82ee`;
  - the traceability matrix;
  - the evidence files.

  No file anywhere in the repository has the name.

- **152 rows in the matrix carry reconstructed requirement text (†).** One of them,
  MSG-012 to MSG-020, stands for nine IDs, so the count is 160 IDs.
  - **By status:** 142 `verified`, 8 `withdrawn`, 2 `in-progress`.
  - **By family:**

    | Family | Rows |
    | ------ | ---- |
    | BOOK   | 22   |
    | ACC    | 17   |
    | ORG    | 17   |
    | TRU    | 17   |
    | RATE   | 16   |
    | TRK    | 15   |
    | MSG    | 12   |
    | PROP   | 8    |
    | LEAD   | 8    |
    | PAY    | 8    |
    | ADM    | 6    |
    | SEA    | 6    |

  They still trace to nothing checkable: each `verified` among them proves the
  reconstructed sentence, not the requirement.

- **None changed** in this close-out.

### Release note for the next version

Nothing has been tagged since `v0.5.0` (`cf153b8`, phase 7 slice 2), and no tag was
pushed. The next release is the first to carry listing fees. It carries slices 3, 5, 6
and 7 together. The text below can be pasted.

```markdown
### Breaking: a listing fee's currency is the platform's billing currency

A listing fee is now scheduled, quoted and invoiced in one currency: the platform's
configured billing currency (`LISTING_FEE_CURRENCY`, `GHS` unless configured otherwise).
It is no longer the currency a listing is priced in.

- `POST /admin/listing-fees` refuses a fee in any other currency with `422`
  (`VALIDATION_FAILED`, field `fee.currency`, rule `billing_currency`).
- `ListingFeeView.fee.currency`, and every invoice's and receipt's currency, are always
  the billing currency, whatever the listing's price currency is.
- The fee schedule holds one fee per listing intent per instant. It is no longer one per
  intent and currency, so `GET /listing-fees` returns at most one fee in force per intent.
- A listing repriced into another currency owes exactly what it owed before. No exchange
  rate or conversion appears on an invoice, a receipt or the ledger.

The types are unchanged. What a currency field means has changed. A client that let an
administrator pick a fee's currency, or that showed a listing's fee in the listing's own
currency, must read the currency from the fee or invoice instead.

### Changed meaning: an invoice period can be shorter than a month

A listing is invoiced for the earliest dates no paid period covers. When a payment is
charged back while a later period is already paid, the next invoice covers only the dates
between them, and costs the full monthly fee: fees are never pro-rated.
`ListingFeePeriodView` is usually one month, but not always. An unpaid invoice for later
dates is voided and replaced when a chargeback uncovers earlier ones.
```

### Phase 7 handoff

- **Open:**
  - MSG-012 to MSG-020, FEE-013 and PAY-056, `in-progress`;
  - PAY-023 and PAY-055, not built;
  - the 12 PAY IDs with no row.

  Every one of these waits first on `SRS-PMTP-001`'s text, except FEE-013. Its gap is
  one unit test and a decision about documents.

- **Production:**
  - `FEATURE_PAYMENTS` is off until [GATE-PSP];
  - scheduling a fee is refused while it is off (FEE-017);
  - publication is gated only once a fee is in force (ADR-0010).
- **Left alone, as instructed:** the viewings `40P01` under TRK-008, and
  `feat/payouts-approval-execution`, which must never be merged.

## CR-001 follow-up: free amendments, INV-A6 on the live lifecycle, INV-B13, 2026-12-14

This is not a phase 8 slice. CR-001 took the baseline to 1.1 and named two pieces of
work it created, and this is both, in one pull request:

- **A free reservation may be amended** (BOOK-029 to BOOK-031). This gives INV-A6 the
  live proof that slice 2's notes above say it lacked.
- **INV-B13 is raised:** a fee receipt is reproducible from the invoice's stored snapshot
  and the ledger alone. INV-B10 stays withdrawn.

Each requirement is judged below against its statement in `docs/specs/SRS-PMTP-001.pdf`,
not against the phase 6 or phase 7 notes, which predate the reconciliation.

### What an amendment does now

`POST /bookings/{bookingId}/amendments`, by the guest alone (`BookingAmend`, checked in
the use-case):

- **When.**
  - A free reservation while `requested` or `confirmed`.
  - A guest-payment booking while `confirmed`, as before.
  - Either only before its arrival date on the property's calendar (`isAmendable`).
  - Anything else is `BOOKING_STATE_INVALID`.
- **One transaction,** serializable and retried on `40001` and `40P01`, as every
  inventory write is. In order, it:
  1. locks the booking and checks its version;
  2. expires a request whose deadline has passed;
  3. checks the state;
  4. requires the listing to be on sale and the unit not archived, as a hold does;
  5. releases lapsed holds and requests on the new nights (INV-A5);
  6. prices the new nights;
  7. moves the allocation with one `UPDATE` of its `stay`, whose guard takes the new
     nights before it gives back the old;
  8. writes the booking at version + 1, and appends its `amended` event;
  9. audits it, and tells the front desk.
- **No money for a free reservation.** A dearer stay is accepted, and a cheaper one
  refunds nothing. The booking's `totalMinor` is what the guest settles with the host.
- **A request keeps its deadline.** `respond_by` never moves, and the database refuses
  any change to it. The listing organization answers the new dates by the old deadline.
  - Each front-desk member gets `booking.reservation_amended` and the
    `reservation_amended` email.
  - The email says whether an answer is still due.
- **A request past its deadline is not moved.** It is expired, the expiry is committed,
  and the call answers `410 RESERVATION_EXPIRED`, as the answer route does (BOOK-045).

### The requirements, against their statements

**BOOK-029, `in-progress`.** "A booking amendment shall be a distinct record carrying the
requested change, the price difference, its approval state and the resulting payment or
refund action."

- **The record** is the `amended` event: one append-only `booking_events` row per
  amendment.
- **It carries:**
  - the change, as `from` and `to`;
  - the difference: both totals, `differenceMinor`, and both snapshots;
  - the action: `resultingAction`, `none` for a free reservation and `refund` when the
    dormant path owes one, with `refundableMinor`.
- **Four of those fields are new:** `differenceMinor`, `resultingAction`,
  `previousSnapshot` and `snapshot`. No route returns an event's details, so the API is
  unchanged.
- **It has no approval state.** CR-001 lets the guest amend and says nothing of
  approval. An amendment applies at once or is refused. Recording a constant "not
  required" would promote the row on a vacuous clause. The question is put to the
  product owner below.

**BOOK-030, `verified`.** "A date amendment shall acquire the new dates under the same
serialization as a new hold before releasing the old dates, and shall fail without side
effects if the new dates are unavailable."

- Proven on free reservations by INV-A6 below.
- Also by `reservations.spec.ts` "fails with no side effect when a new night is taken,
  and leaves the old nights held (BOOK-030)".
- "The same serialization" is literal: the same trigger, constraints, isolation and
  release of lapsed claims that a hold uses.

**BOOK-031, `implemented` → `verified`.** "An amendment shall produce a new price
snapshot and shall preserve the original, so that the difference is evidenced."

- The close-out's gap was "no test reads the original snapshot after an amendment". It is
  closed by `reservations.spec.ts` "keeps every snapshot the reservation has had, with
  the change and the difference between each (BOOK-029, BOOK-031)". The test:
  - amends twice, with the cancellation policy changed in between;
  - reads back the original, the one between and the current snapshot, each exactly;
  - finds each one pricing its own nights under the policy first captured;
  - has the record refuse `UPDATE` and `DELETE`.
- Before this work, a second amendment overwrote the first one's snapshot, which then
  survived only as its total.

**BOOK-032 stays withdrawn, and the dormant path keeps what it did.**

- On a guest-payment booking, a dearer amendment is refused with
  `AMENDMENT_REQUIRES_PAYMENT`, and a cheaper one refunds under the captured policy.
- BOOK-032 would hold the new nights until the difference is paid. Refusing keeps an
  unpaid amendment from taking effect, which is as near as the dormant path came.
- The rule is chosen by the booking's `collection`, fixed when the booking was made. A
  `platform` booking exists only if it was requested while `FEATURE_GUEST_PAYMENTS` was
  on.

### INV-A6: what changed

**Before.** INV-A6 was `verified` on the dormant path only: `stay-inventory.spec.ts`
"INV-A6", three tests. Slice 2 records why: a free reservation could not be amended.

**Now.** `reservation-inventory.spec.ts` "INV-A6" proves it on free reservations, with
twenty tests on PostgreSQL. The three dormant tests still run, unchanged, and pass.

- **Four races, in rounds,** with the calendar's counts checked against the allocations
  after every round:
  - an amendment, a second amendment and four guests race for a night both moves want,
    and exactly one gets it (four rounds);
  - five guests race for the nights an amendment gives up. All are refused when it
    fails, and at most one is served when it commits (six rounds, alternating);
  - an overlapping move and six guests: the night it wants goes to it or to one guest,
    never both, and the night it gives up only if it lands (four rounds);
  - a doubled amendment and the host's answer to the same request: one lands, and the
    nights move once (three rounds).
- **The whole request path, against a move held open** on its own connection (four
  tests):
  - a request for the night the move gives up is refused at once. After `COMMIT` it is
    taken, and after `ROLLBACK` refused;
  - a request for the night the move wants waits. It is refused at `COMMIT`, and served
    at `ROLLBACK`.
- **Each guard alone, against raw writers** (twelve tests): the counted decrement,
  `inventory_allocations_no_overlap` with the unit given fifty to sell, and
  `bookings_no_overlap_excl` with the allocation layer bypassed.

**What the interleavings showed.**

- A request for the night an open amendment gives up does not wait. That night's
  committed count is still nought, so the conditional decrement matches no row and waits
  on nothing.
- A request for the night it wants waits on the row the amendment has locked.
- So no night an amendment gives up is free to anyone before the amendment has
  committed.

### Mutation run

The INV-A6 tests ran against a copy of the spec whose setup dropped guards after the
migration rebuild, and printed the guards left. The copy was deleted afterwards, and
nothing of it is committed. The next run rebuilds the schema from the migrations.

| Dropped                                    | Exit | Result                  | What failed                                                                                                                                                                                                                 |
| ------------------------------------------ | ---- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nothing                                    | 0    | 20 passed               |                                                                                                                                                                                                                             |
| The trigger and both exclusion constraints | 1    | **20 failed**           | Every test. All six contenders got the night two moves wanted; five guests got a night given up, against at most one; four got the night an overlapping move wanted; the forced writers never waited, or were never refused |
| `inventory_allocations_guarded` alone      | 1    | **16 failed**, 4 passed | Every race and the whole path: refusals came back as a raw `23P01`, the counts stopped matching the allocations, and the open move made nobody wait. The four `bookings_no_overlap_excl` cases passed                       |
| `inventory_allocations_no_overlap` alone   | 1    | **2 failed**, 18 passed | The two outcomes that constraint decides: the night given up, refused after `ROLLBACK`, and the night wanted, refused at `COMMIT`                                                                                           |
| `bookings_no_overlap_excl` alone           | 1    | **4 failed**, 16 passed | Its four cases, the accepting ones too: with the allocation layer bypassed, nothing else makes the second writer wait                                                                                                       |

Three results a reviewer should know:

- **With the trigger in place, either constraint can go and every race through the
  use-cases still passes.** The counted decrement alone serialises them. The per-layer
  tests are what show each constraint doing its own work.
- **Dropping the trigger also turns off `inventory_allocations_no_overlap` for new
  rows.** The application writes `exclusive = false`, and only the trigger sets it from
  the unit's capacity. That is why the trigger alone fails sixteen.
- **A refusal can surface as a raw `23P01`, but only once the guards are gone.**
  - `CreateBookingUseCase` inserts the booking outside `claimingInventory`.
  - So with the trigger dropped, a request meeting `bookings_no_overlap_excl` got the
    raw error, not `UNIT_UNAVAILABLE`.
  - It cannot happen while the allocation guards stand, so this work records it and
    leaves it alone.

### INV-B13: a new test, and why

CR-001 says the phase 7 evidence already proves the property. It does not.

- **Why the existing tests fall short.** The receipt test in `listing-fees.spec.ts`, and
  the e2e journey, each read a receipt once, straight after payment. A receipt built from
  whatever is true now, such as the fee in force, passes both.
- **So a test was written:** `listing-fees.spec.ts` "INV-B13: a fee receipt is
  reproducible from the invoice and the ledger alone (FEE-009)". In order, it:
  1. pays an invoice at 150.00 and keeps its receipt;
  2. moves everything a receipt must not be built from: the fee rises to 175.00, the
     listing's next invoice is issued and paid at it, and ninety days pass. The receipt
     is unchanged, and the second one reads 175.00;
  3. rewrites the ledger posting to 140.00, past its append-only guards and still
     balanced. There is no receipt (`does not bear out`), not one from the invoice
     alone;
  4. puts the ledger back. The same receipt returns;
  5. moves the invoice's stored dates a week, past their guards. The receipt follows
     them, while the period the payment granted does not move.
- **The fee cannot be moved the same way, and need not be.** The composite foreign key
  `listing_fee_invoices_fee_from_schedule` binds an invoice's fee to the schedule entry
  it cites. A trigger cannot switch it off, and the entry never changes, so the stored
  fee and its citation are one figure.

**Negative controls.** `GetListingFeeReceiptUseCase` was mutated, the INV-B13 test run,
and the file restored. Nothing of the mutations is committed.

| Mutation                                     | Exit | Result     | Where it failed                                                              |
| -------------------------------------------- | ---- | ---------- | ---------------------------------------------------------------------------- |
| The fee from the schedule in force now       | 1    | **failed** | Step 2: the receipt changed when the fee did                                 |
| No comparison with the ledger                | 1    | **failed** | Step 3: a receipt was given while the ledger disagreed                       |
| The dates from the period granted            | 1    | **failed** | Step 5: the receipt did not follow the invoice                               |
| The fee from the cited schedule entry, by id | 0    | passed     | Survives by construction: the foreign key makes the two one figure, as above |

### Decisions a reviewer might make differently

Each is reversible.

- **A request past its deadline is expired and answered `410`,** and the expiry
  commits. The alternative was a `409` that changes nothing, leaving the sweeper to
  expire it.
- **New nights need a listing on sale and a unit not archived,** as a hold does. This
  also applies to the dormant path, which before checked neither.
- **Lapsed holds and requests on the new nights are released first** (INV-A5), so a
  stale claim does not refuse an amendment that a new request would win.
- **The front desk is told, the guest and the host are not.** The guest made the change.
  The host organization is told only if it is also the listing organization.
- **The dormant rule is chosen by the booking's `collection`, not by the flag.** A
  booking paid on the platform stays one, whatever the flag says later.

### For the product owner

- **BOOK-029: must the host approve an amendment?**
  - If not, the record can carry an approval state of "not required", and the row can
    close.
  - If so, an amendment needs a pending state that holds both sets of nights until the
    answer: a slice of its own.
- **CR-001 contradicts itself on INV-B10.** Its table "Impact: requirements amended, not
  withdrawn" still says "INV-B10: Pending; see _Open for decision_". Its settled section
  withdraws INV-B10. This work follows the settled section and leaves the change request
  alone, since it is yours.

### Existing tests changed

No assertion was loosened.

- **`reservations.spec.ts`:** "refuses to amend a free reservation, requested or
  accepted (BOOK-030)" is removed. Its behaviour is what CR-001 replaced, and the
  instruction was to replace it, not work around it. Eight amendment tests replace it,
  including the refusals that still apply: anyone but the guest, a stay begun, a
  declined or withdrawn request.
- **`reservation-inventory.spec.ts`:** `backendOf`, `blockedOnLock`, `refusalOf` and
  `templateAndHolds` moved to the outer scope for the INV-A6 tests to share. No
  assertion changed.
- **`listing-fees.spec.ts` and `reservations.e2e-spec.ts`:** tests added, none changed.

### Migrations, contract and API

- **No migration.** The database already allowed a date change with no status change
  (`pmtp_bookings_guard`), and the move uses the existing trigger.
- **No contract type changed.** One doc comment in `packages/contracts/src/fees.ts` now
  cites INV-B13.
- **The amendment route's behaviour changed.** OpenAPI and Postman were regenerated:
  - free reservations are accepted;
  - `410 RESERVATION_EXPIRED` is new;
  - the summary and the `409` text changed.
- **The receipt route** cites INV-B13 in its description.
- **A new outbox event**, `booking.reservation_amended`, with the email template
  `reservation_amended`.

### A setup failure seen twice, outside this change

Two local runs failed while creating a test user, before any assertion. `createActiveUser`
got "That link is invalid or has expired" from `VerifyEmailUseCase`, because `findLive`
found no live token.

- **Where:**
  - once in a mutation run of `reservation-inventory.spec.ts`;
  - once in `stay-inventory.spec.ts` "by bookings_no_overlap_excl alone: the same
    confirmation is accepted when the other rolls back".
- **Reruns of both passed.**
- **Ruled out:**
  - the outbox relay's background tick, since tests boot as `api`;
  - a parallel spec, since integration runs one file at a time;
  - another connection to the database;
  - the resend cooldown, which is per user;
  - a transaction left open in the pool, since neither spec opens one.
- **Not seen in CI.** No failed run on `main` or a branch in recent history shows it.
- **The cause is not found.** `stay-inventory.spec.ts` and the user helpers are
  untouched by this change. It is recorded here so the next occurrence can be matched.

### Verification

`pnpm verify` on 2026-12-14, its exit code read from its log, not through a pipe:
**0**. `pnpm format:check` was run again after the last edit to these documents: clean.

| Suite       | Files | Tests |
| ----------- | ----- | ----- |
| unit        | 68    | 2061  |
| integration | 54    | 1025  |
| e2e         | 32    | 316   |
| realtime    | 2     | 6     |

This change adds:

- **2 unit tests,** in one new file (`amendment.spec.ts`);
- **28 integration tests:** 20 for INV-A6, 8 for amendment and 1 for INV-B13, less the
  one removed;
- **2 e2e tests.**

### Handoff

- **Branch:** `feat/bookings-amend-free-reservations`, from main at `589b703`. One pull
  request.
  - It carries no migration.
  - It changes the API's behaviour and description, not its types.
  - It changes INV rows: INV-A6's evidence, INV-B10's text (status unchanged) and a new
    INV-B13.
- **Left alone, as instructed:**
  - the viewings `40P01` under TRK-008;
  - `feat/payouts-approval-execution`;
  - the RATE-002 constraint;
  - the open Dependabot pull requests.

## Listing fees pause while fee collection is off, 2026-12-15 (later)

This is a follow-up to phase 8's close, made in the same pull request as phase 8's revised
upgrade rule. Its migration is `1797510000000-ListingFeeCollectionPauses`.

The product owner answered on 2026-12-15, after phase 8 closed, and the answer is in
ADR-0010's "Settled after acceptance", recorded before any code:

- **Listing fees pause their clock while fee collection is off, as subscriptions do.**
  The clock stops when collection stops, and resumes without resetting when it comes
  back.
- **A listing already lapsed stays lapsed.**
- **Why.** The argument is stronger here than for subscriptions:
  - a lapsed subscription removes capability;
  - a lapsed listing fee withdraws listings from the public catalogue;
  - switching payments off must never take down the catalogue.

It closes the corner that slice 5's "For the product owner" raised and FEE-017 narrowed.
FEE-017 already refuses to schedule a fee while collection is off. Until now, though,
switching collection off once a fee was in force still withdrew every listing whose
cover ended, from the day it ended, because nobody could pay.

Requirements: FEE-010, FEE-011, FEE-012, FEE-017, FEE-020 and INV-D8.

### Read this first: the pause before production

- **No listing owes a fee in production before `[GATE-PSP]`.** FEE-017 refuses to
  schedule one while collection is off. So the pause matters only once collection has
  been on and is switched off again.
- **Switching `FEATURE_PAYMENTS` off no longer takes down the catalogue.** A listing
  whose cover ends while collection is off stays public, and so does one in a response
  window.
- **The pause is recorded by the jobs, as the subscriptions' is.**
  - Each run of the lapse, billing and reminder jobs records whether collection is on,
    before it reads anything.
  - So up to a minute of the clock can run between the switch and the record.
  - A deployment that switches collection off with no job running keeps the clock
    going. Jobs run where `APP_ROLE` runs them.
- **An overdue listing's days past its cover are not invoiced, on purpose.**
  - When it renews, FEE-021 invoices the earliest dates from today that nothing covers.
  - So the listing stayed public from the cover's end to the payment without paying
    for those days.
  - A response window works the same way: the days before its first payment are not
    invoiced either.
  - A subscription differs. A month in dunning begins at the cover's end, so paying it
    pays for its dunning days.
  - **Decided later still on 2026-12-15: those days are never invoiced.** No code
    changed. The reason, and why it differs from FEE-021, stands beside the behaviour,
    under
    ["Why an overdue listing's days are not invoiced"](#why-an-overdue-listings-days-are-not-invoiced-fee-012-beside-fee-021).
- **A listing taken down while overdue cannot come back without paying.** That is the
  response window's rule too: only `paid` and `not_owed` let a listing publish.

### The clock

`fee_collection_pauses` is now one record for both kinds of fee. It is the subscriptions'
record from phase 8's close, unchanged. `FeeCollectionPauses` moved from the subscription
code to `fee-collection-pauses.ts`, unchanged.

`pmtp_fee_clock_reaches(from, due, at)` answers one question: when does a clock that
started at `from`, and was due at `due`, actually fall due?

- **Time collection was off does not count.** It counts in seconds, so no time zone or
  daylight saving moves it.
- **A pause still open is taken to end at `at`.** While collection is off, every answer
  reads "if it resumed now". So nothing lapses while it is off.
- **A clock that ran out before collection stopped has lapsed.** A pause after that
  moves nothing.
- **`pmtp_dunning_clock_reaches` is now this function, counted in days.** Subscriptions'
  dunning and listing fees' lapses read one timeline.

A listing fee has no grace after its cover: the listing lapses on the first day nothing
covers. So the clock that stops is the time a listing has to pay before that day:

| Clock                | Runs                                                                                                  | Due                             |
| -------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------- |
| After a paid period  | The calendar month before the cover ends, in the property's calendar, in which the next period is due | When the cover ends             |
| In a response window | The first fee's first month, from the fee's instant                                                   | When the window ends, as before |

A listing lapses later by exactly the time collection was off within that month. A
pause before the month moves nothing. A cover that a chargeback ended has no clock,
paused or not. The money was taken back, and collection being off did not cause that.

### The standing

`pmtp_listing_fee_position(listing, at)` answers the standing, the instant the listing
lapses unless it pays, and the date its cover ended. `pmtp_listing_fee_standing` returns
its standing. The publish gate, the public read, search, the jobs and the triggers all
call it, as before.

| Standing          | When                                                                                                                                                    | Public | May publish |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ----------- |
| `not_owed`        | No fee in force for the listing's intent                                                                                                                | Yes    | Yes         |
| `paid`            | A paid period covers today, as far as no chargeback ended it                                                                                            | Yes    | Yes         |
| `response_window` | Published before the first fee for its intent, and that fee's first month has not run on the clock, with no chargeback                                  | Yes    | No          |
| `overdue` (new)   | Published, the cover ended, and the month before that end has not run on the clock, because collection was off for part of it. Never after a chargeback | Yes    | No          |
| `unpaid`          | None of these                                                                                                                                           | No     | No          |

**The database's existing guards decide the rest, unchanged.**

- `listings_fee_lapse_only_when_unpaid` refuses a fee lapse while the listing is
  overdue, whoever writes it.
- `listings_published_with_fee_paid` refuses a publication unless the listing is `paid`
  or `not_owed`.

### The jobs

- **The lapse job** records the pause first, then withdraws only `unpaid` listings, as
  before. An overdue listing is in standing, so it is left alone.
- **The billing job** records the pause first. While collection is off it invoices
  nothing, and the run succeeds.
  - **This changes slice 5's behaviour.** Until now a run with collection off and a
    listing to bill failed, and was recorded as failed in `job_runs`.
  - The pause record now shows that collection was off.
- **The reminder job** records the pause first. While collection is off it reminds
  nobody, because nothing can be paid.
  - A reminder falls due `LISTING_FEE_REMINDER_DAYS` (7) before the lapse on the clock,
    not before the cover's end.
  - A lapse that moved later is reminded later.
  - A listing whose period ended while collection was off is reminded once collection
    resumes. The reminder carries the instant it lapses.
  - A cover that a chargeback ended has no clock. It is reminded a week before that end,
    as before the pause existed, and not after it.
  - Where the lapse moved, the reminder says so: "Fee collection was off, so the
    listing stays published until …", or "… off for part of the month before it …"
    for a period still running. Its details carry `lapsesAt`.

### Why an overdue listing's days are not invoiced (FEE-012, beside FEE-021)

**The behaviour, unchanged, and now decided.** A listing is `overdue` from the day its
cover ends until it pays, or until its moved lapse. When it pays, its new period starts
that day: FEE-021 invoices from today when nothing covers today. So the days between the
cover's end and the payment are never invoiced. They are:

- the days it stayed public while fee collection was off;
- the time the pause took from its month to pay, which it gets back once collection
  resumes.

**The reason, recorded by the product owner later still on 2026-12-15:**

- The listing was public on those days only because the platform could not take money.
- Billing someone for the platform's own outage is the wrong way round.

**It differs from FEE-021 on purpose.**

- FEE-021 invoices a listing for the earliest dates nothing covers, so that dates a
  customer left uncovered, as by charging its payment back, are billed when it pays
  again.
- Read that way, an overdue listing's days are the earliest dates nothing covered, and
  the listing was public on them.
- They are not billed, because a collection outage is not a customer leaving dates
  uncovered. The customer could not pay, because the platform could not take the money.
- As built, FEE-021 starts from today, so the overdue days fall before it. That is now
  the rule, not a side effect of where FEE-021 starts.
- **Do not make overdue days follow FEE-021.** A change that bills a listing from where
  its cover ended must still leave out the days it was overdue.

**Subscriptions are unchanged, and differ.** A subscription month paid after a pause is
dated from the cover's end, as every month in dunning is. So a subscriber who pays once
collection resumes pays for the days it held its entitlements while collection was off.
The decision is about listing fees, and nothing changed for subscriptions. Phase 8's
evidence asked whether the same reason applies to them.

**It does not, and the two do not contradict each other** (the product owner,
2026-12-16; ADR-0010). The subscriber keeps paying for its pause days, exactly as built.
Read the two behaviours together, and never make one match the other:

> The platform does not raise new charges for its own outage, and it does not discount a
> month a customer received in full.

- **The listing case** was an extra invoice raised after the fact for outage days. Not
  raising it is the first half of the sentence.
- **The subscription case** is an ordinary month that happens to overlap one. The
  subscriber held its entitlements on every day of it, so charging the month in full is
  the second half.
- Phase 8's evidence carries the same sentence beside the subscription behaviour, under
  "Dunning stops while fee collection is off".

### The contract

The shape changes only by addition:

- `ListingFeeStandingState.Overdue` (`overdue`). A frontend switch over the standing must
  handle it;
- `ListingFeeStandingView.overdue`, set only while overdue: `ListingFeeOverdueView`, with
  `coverEndedOn`, `lapsesAt`, `secondsLeft`, `paused` and `timeZone`;
- `ListingFeeResponseWindowView.paused`;
- `lapsesAt` in a `listing_fee_period_ending` notice's details, where the lapse moved.

**One meaning changes.** A response window's `endsOn` and `endsAt` move later by the time
collection was off. While collection is off they read as if it resumed now, and
`secondsLeft` stands still. No route was added or removed.

These fields shipped in v0.6.0, so the next release note must say that their meaning
changed.

### Proof

`test/integration/listing-fee-pauses.spec.ts` holds 15 tests, all passing. Each moves the
clock through a pause and its end, then reads the public surface, the jobs, the billing
screen and the database's own refusals at each step.

| Test                                                   | What it proves                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stops the clock and resumes it without resetting       | The cover ends on 14 April. Collection is off from 10 April, noon, to 25 April, noon, with three and a half days of the month left. The listing stays public and `overdue`, and lapses on 29 April at 00:00, not at once, and not a month after the resume                                           |
| Counts only off-time within the month before the end   | A three-day pause moves the lapse of a cover ending that month by three days. It does not move one whose month began after the pause                                                                                                                                                                 |
| Renews while overdue                                   | The listing never leaves the public surface. The renewal runs from the day it is paid, and the overdue days are not invoiced                                                                                                                                                                         |
| A response window's clock stops too                    | Nothing is invoiced while collection is off. The window ends five days and a second late, not a month after the resume                                                                                                                                                                               |
| No revival                                             | A listing whose cover ended 30 seconds before collection stopped stays lapsed. It is not reminded, is withdrawn by the job while collection is off, cannot publish unpaid, and comes back only by paying                                                                                             |
| A chargeback lapses at once, paused or not             | The month in force: unpaid that day, and withdrawn while collection is off. A month paid in advance: the month in force runs to its end, then the listing lapses with no clock                                                                                                                       |
| A chargeback, the clock and the reminder               | A cover a chargeback ended has no clock. It is still reminded a week before that end, in the plain wording. A chargeback of a month that had already run out, on the day it ended, leaves the listing overdue and its lapse where it was                                                             |
| A month charged back once it had run out, while off    | Its clock is untouched: the listing stays overdue, is reminded once collection resumes with the moved instant, and lapses then                                                                                                                                                                       |
| An overdue listing taken down stays down until it pays | Withdrawn by its organization while overdue, it reads `unpaid`, and cannot publish again until it pays                                                                                                                                                                                               |
| Reminders, period ended while off                      | Nobody is reminded while collection is off. Once it resumes, the listing is reminded a week before its moved lapse, with that instant                                                                                                                                                                |
| Reminders, period still running                        | A three-day pause moves the reminder from the 7th to the 10th, and the text says until when the listing stays published                                                                                                                                                                              |
| Reminders, collection stopping inside the week         | A listing never reminded, whose collection stops four days before its cover ends, is not reminded while collection is off. Once it resumes, it is reminded at once, with the moved instant                                                                                                           |
| The database refuses an early lapse                    | A raw fee-lapse write is refused (`listings_fee_lapse_only_when_unpaid`) one second before the moved lapse, and allowed at it                                                                                                                                                                        |
| The clock on its own                                   | `pmtp_fee_clock_reaches` read directly. Off-time within the clock counts. A clock that started inside a pause runs from its end. A pause after the clock ran out moves nothing, to the second at the boundary. An open pause ends at the instant asked about. The dunning clock is the same function |
| Three jobs at once, in rounds                          | The lapse, billing and reminder jobs seeing collection off together open one pause, and seeing it back on close it once, three rounds                                                                                                                                                                |

**Elsewhere:**

- `fee-publication-journey.e2e-spec.ts` gains one test: over HTTP, the listing stays at
  `GET /published-listings/{id}` while collection is off, and its billing screen reads
  `overdue` and `paused`. It comes down only once the time it had left has run.
- The subscription specs still pass unchanged: `subscription-endings.spec.ts`'s seven
  dunning-pause tests read the shared clock through `pmtp_dunning_clock_reaches`.

**No existing assertion was loosened.**

- `listing-fee-standing.spec.ts` now also asserts `overdue: null` and the response
  window's `paused: false`.
- Two specs changed only the path they import `FeeCollectionPauses` from.

### Decisions a human might have made differently

- **The clock is the month before the cover ends, not a grace after it.** A listing fee
  has never had a grace, and the product owner asked for the clock to stop, not for one
  to be added. With collection on throughout, every listing lapses exactly when it did
  before.
- **The overdue days are not invoiced.** This was in "Read this first", for the product
  owner, who decided it later still on 2026-12-15: they are never invoiced. The reason
  stands beside the behaviour, above.
- **A pause before the month moves nothing.** A listing that renewed early, and whose
  next month began after collection resumed, had its whole month to pay in.
- **One pause record for both kinds of fee.** `FEATURE_PAYMENTS` is one switch, so the
  record of it is one timeline.
- **The reminder is due by the clock, not by the calendar.** A reminder that said "ends
  on 14 April" while the listing would stay public until the 29th would mislead.

### Found by the mutation run: a reminder this branch had stopped sending

The first version of this change rewrote `pmtp_listing_fee_periods_ending` to remind by
the clock. It also left out any cover whose end a chargeback had caused, so that no
reminder would promise a moved lapse that such a cover does not have.

**That went too far.** Take a listing whose month paid in advance is charged back before
it begins. Its cover now ends with the month in force, and nothing is paid after it.

- The earlier function reminded it a week before that end, which is right. The month in
  force still covers today, and paying the next period keeps the listing up.
- The rewritten one never did.

No test covered the case, so nothing failed. The mutation run showed it: P15, which
removed the exclusion, survived. Reading why it survived found the gap.

**The fix.** A cover a chargeback ended now has no clock, rather than no reminder. Its
lapse is its end.

- It is reminded a week before that end, in the plain wording, as it was before this
  change.
- It is not reminded once the end has passed: the listing has lapsed, and the chargeback
  notice already told the organization.

`1797510000000` has not shipped, so the migration was corrected in place.

**The proof.**

- The test "gives a cover a chargeback ended no clock, but still reminds it before that
  end" covers the case.
- Run 2 below puts the regression's effect back as mutation R1, and that test fails
  on it.

### Mutation run

**How it ran.**

- Each mutation edits the migration or the code in a separate worktree. It then runs
  `listing-fee-pauses.spec.ts` with `--bail=1`, and restores the file.
- Every restore was checked byte for byte against a copy taken before the run.
- A mutation of the migration runs against a schema the integration setup rebuilds from
  the edited migration.
- Run 1 was at `de59632`, when the spec held 11 tests. Run 2 was at `4b73e6b`, with
  its 15.
- Both ran on their own database and Redis index, apart from the branch's. Neither
  needed a retry for the infrastructure.

**Run 1: 20 of 26 killed.** Each row names the first test that failed.

| ID  | Mutation                                                                                         | Killed by                                              |
| --- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| P1  | Clock: ignores every pause (due at the instant it was due)                                       | Stops the clock and resumes it without resetting       |
| P2  | Clock: a pause still open counts no time until it is closed                                      | Stops the clock and resumes it without resetting       |
| P3  | Clock: resets when collection resumes (the whole month again)                                    | Stops the clock and resumes it without resetting       |
| P4  | Clock: a clock that ran out before collection stopped is revived (drop the ran-out return)       | **Survived**, all 11 tests passing                     |
| P5  | Clock: a pause starting the instant the clock runs out revives it (>= to >)                      | **Survived**, all 11 tests passing                     |
| P6  | Cover clock: no time before the cover ends (a pause moves nothing)                               | Stops the clock and resumes it without resetting       |
| P7  | Cover clock: two months before the cover ends (a pause before its month counts)                  | Counts only off-time within the month before the end   |
| P8  | Position: never overdue (a cover ending while collection is off lapses at once)                  | Stops the clock and resumes it without resetting       |
| P9  | Position: a cover a chargeback ended keeps a clock                                               | A chargeback lapses at once, paused or not             |
| P10 | Position: a chargeback of a month already run out also stops the clock (drop "< upper")          | **Survived**, all 11 tests passing                     |
| P11 | Position: a listing taken down is overdue too (drop the status check)                            | An overdue listing taken down stays down until it pays |
| P12 | Response window: its clock ignores pauses                                                        | A response window's clock stops too                    |
| P13 | Reminders: due a week before the cover ends, not the moved lapse                                 | Reminders, period ended while off                      |
| P14 | Reminders: also once the listing has lapsed (drop p_at < lapses_at)                              | **Survived**, all 11 tests passing                     |
| P15 | Reminders: a cover a chargeback ended is reminded too                                            | **Survived**, all 11 tests passing                     |
| P16 | Reminders: only while the period still covers today (a period ended while off is never reminded) | Reminders, period ended while off                      |
| A1  | Lapse job: does not record whether collection is on                                              | Stops the clock and resumes it without resetting       |
| A2  | Billing job: does not record whether collection is on                                            | A response window's clock stops too                    |
| A3  | Billing job: tries to invoice while collection is off                                            | A response window's clock stops too                    |
| A4  | Reminder job: reminds while collection is off                                                    | **Survived**, all 11 tests passing                     |
| A5  | Reminder job: does not record whether collection is on                                           | Reminders, period ended while off                      |
| A6  | Reminder: never says the lapse moved                                                             | Reminders, period ended while off                      |
| A7  | Reminder: the wording for an ended period and a running one swapped                              | Reminders, period ended while off                      |
| A8  | Billing screen: never says the clock is paused                                                   | Stops the clock and resumes it without resetting       |
| A9  | Lapse job: overdue is out of standing                                                            | Stops the clock and resumes it without resetting       |
| A10 | Pauses: collection back on never closes the open pause                                           | Stops the clock and resumes it without resetting       |

**The six survivors, and what was done about each:**

- **P4 and P5, the clock's "ran out" rule and its boundary.**
  - For any question about the present they change nothing. A clock that ran out has
    lapsed either way, and every standing reads the same.
  - They show only in the instant the clock reports.
  - "The clock on its own" now reads the clock directly, to the second at the boundary.
- **P10, a chargeback of a month that had already run out.** No test charged back such a
  month. "A month charged back once it had run out, while off" does now, and so does the
  second half of "A chargeback, the clock and the reminder".
- **P14, reminding a listing once it has lapsed.** "No revival" now also asserts that a
  listing past its lapse is not reminded.
- **P15, reminding a cover a chargeback ended.** It survived because no test reached the
  case, and that exposed the regression above. Its code is gone, so run 2 replaces it
  with P15b and R1.
- **A4, reminding while collection is off.** Every scenario's pause began more than a
  week before the lapse, so no reminder was due while collection was off.
  "Reminders, collection stopping inside the week" stops collection inside that week.

**Run 2: all 8 killed.** It ran the five survivors whose code is unchanged, and three
new mutations of the corrected reminder:

- P10r carries P10 over to the reminder;
- P15b gives a cover a chargeback ended the clock again;
- R1 puts the regression's effect back.

The baseline passed first, 53 of 53: the 15 tests here, and the 38 of
`subscription-endings.spec.ts`.

| ID   | Mutation                                                                                   | Killed by                                           |
| ---- | ------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| P4   | Clock: a clock that ran out before collection stopped is revived (drop the ran-out return) | The clock on its own                                |
| P5   | Clock: a pause starting the instant the clock runs out revives it (>= to >)                | The clock on its own                                |
| P10  | Position: a chargeback of a month already run out also stops the clock (drop "< upper")    | A chargeback, the clock and the reminder            |
| P10r | Reminders: a chargeback of a month already run out also stops the clock (drop "< upper")   | A month charged back once it had run out, while off |
| P14  | Reminders: also once the listing has lapsed (drop p_at < lapses_at)                        | No revival                                          |
| P15b | Reminders: a cover a chargeback ended runs on the clock                                    | A chargeback, the clock and the reminder            |
| R1   | Reminders: a cover a chargeback ended is never reminded (the regression's effect)          | A chargeback, the clock and the reminder            |
| A4   | Reminder job: reminds while collection is off                                              | Reminders, collection stopping inside the week      |

### Migration `1797510000000-ListingFeeCollectionPauses`

Hand-written, forward-only, and reviewed line by line. **It holds no records:** it adds
and replaces functions only, and creates no table, constraint or trigger.

- **It adds** `pmtp_fee_clock_reaches`, `pmtp_listing_fee_cover_lapses_at` and
  `pmtp_listing_fee_position`.
- **It replaces two functions, keeping each signature:**
  - `pmtp_dunning_clock_reaches`, now the shared clock counted in days;
  - `pmtp_listing_fee_standing`, now the standing `pmtp_listing_fee_position` answers.
    Every trigger and reader that calls it reads the new rule, unchanged.
- **It recreates `pmtp_listing_fee_periods_ending`**, which returns two more columns: the
  instant the listing lapses, and whether its period has ended.
- **Its `down` restores the three earlier functions, verbatim, and drops the new ones.**
  With no records of its own it reverts over any data. The earlier rule then reads an
  overdue listing as `unpaid`.

**Applied to a fresh database and to a populated one, on 2026-12-15.**

- It was applied fresh, through the migration CLI.
- It was then populated by the e2e pause journey, reverted over that data and applied
  again, with every count unchanged.
- One check ran both of this pull request's migrations. Its steps and results are in
  phase 8's evidence, "Follow-ups to the close", under "Migrations `1797510000000` and
  `1797520000000`".

### Recorded runs

The runs of this change, with the upgrade rule's and the timing's, are recorded once,
in phase 8's evidence, "Follow-ups to the close", under "Recorded runs (the
follow-ups)".

## Overdue days decided, and INV-D8 at the limit of one statement, 2026-12-15 (later still)

Made in the same pull request as phase 8's carry rule (phase 8's evidence, "An upgrade is
carried by one invoice before a downgrade takes effect"). No code of phase 7 changed.

- **Overdue days.** The product owner answered the question the pause section's "Read
  this first" raised: an overdue listing's days are never invoiced.
  - The answer is in ADR-0010's "Settled after acceptance".
  - Its reason stands beside the behaviour, under "Why an overdue listing's days are not
    invoiced", and FEE-021's rule points to it.
  - FEE-012's and FEE-021's matrix rows say so.
  - No test changed: "Renews while overdue" already proves the behaviour.
- **INV-D8.** A note on its statement, below. Nothing about its evidence changed.

### INV-D8: four ways to stand, and the limit of one statement

INV-D8's statement now names four ways for a listing to stand for its listing fee. Each
traces to a decision of the product owner, so nothing is wrong:

| Standing          | The clause                                                                                                      | Decided                                                                             |
| ----------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `not_owed`        | Nothing is owed for its intent                                                                                  | 2026-12-13: publication is gated on a fee being in force, not on `FEATURE_PAYMENTS` |
| `paid`            | A paid period covers the present, as far as no chargeback ended it                                              | ADR-0010 itself, 2026-12-10; the chargeback clause on 2026-12-13 (FEE-019)          |
| `response_window` | Published before the first fee for its intent took effect, until that fee's first period ends                   | 2026-12-13: scheduling the first fee never withdraws a listing                      |
| `overdue`         | Published, for the time fee collection was off within the month before its cover ended, until that time has run | Later on 2026-12-15: listing fees pause while fee collection is off                 |

**The statement is at the limit of what one statement can usefully say.** Each clause
after the first two is an exception, with conditions of its own. A reader now has to
hold all four to know whether a listing may be public. One more would make the
invariant a list to check rather than a property to hold.

**So a fifth exception is not a fifth clause.** It means restating INV-D8 around the
property the four share, and then judging its evidence again against the new words.
That changes an invariant's statement, so it goes to the product owner, and its pull
request says so.

**A candidate, for whoever restates it. It is not adopted here.**

- _A listing is visible only while no fee is due for the present whose time to pay has
  run, counting only time fee collection was on._
- Nothing owed, and a paid period, are the cases where no fee is due for the present.
- The response window and `overdue` are the time to pay:
  - the first fee's first month, for a listing published before it;
  - the month before the cover ended, for every other.
- A chargeback leaves no time to pay: a cover it ended lapses at that end.
- Before anyone relies on it, it must be checked against every test in INV-D8's matrix
  row.

**No evidence changed.** INV-D8's statement, its matrix row and its tests are as they
were. This is a note.

## 2026-12-19: re-run under the parallel integration suite

The integration suite now runs its files in parallel, one database per worker. Every
mutation recorded for INV-A's database guards and for the forced lost races was run
again, on `main`'s one-database harness and on the split, on CI's runner. Each was
caught on both, with the same count, and the controls were clean. No test or evidence
here changed. The record: `parallel-integration-suite.md`.
