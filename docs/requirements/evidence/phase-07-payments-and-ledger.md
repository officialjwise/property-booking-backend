# Phase 7 evidence: payments, ledger, refunds and reconciliation

**Status: in progress. Nothing from phase 7 is on `main`.** No INV-B row has new
evidence yet; INV-B1 and INV-B5 stand as phase 6 recorded them.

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
