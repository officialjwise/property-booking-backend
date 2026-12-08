# Phase 7 evidence: payments, ledger, refunds and reconciliation

**Phase 7 is in progress.** Slice 1 covers the ledger and sandbox boundaries.
INV-B1 and INV-B5 carry Phase 6 evidence. INV-B6 has partial evidence from the ledger
tests. The mixed booking, payment, commission, partial refund and dispute run is outstanding.
The December 6 handoff below records the state before the December 8 work.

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

### Merge blocked by GitHub Actions, 2026-12-08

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
