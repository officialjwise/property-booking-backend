# Phase build prompts

One prompt per phase. Each is self-contained: paste it into Claude Code at the repository
root and it has everything needed to build that phase without rereading the specification.

## How to use one

```bash
cd ~/Desktop/property-booking-backend
code .            # open the workspace
claude            # start Claude Code; it reads CLAUDE.md automatically
```

Then paste the phase prompt. Work it to completion, prove it, commit, and only then move
to the next.

## Which model to run

Use **Opus 5.5 at max thinking effort** for every phase. Set it at the start of a session:

```
/model opus
```

and raise the effort when the session opens, before pasting the prompt.

The reasoning behind this, so you can revisit it when your allowance resets:

- The architecture is already decided. The invariants, the ADRs and `CLAUDE.md` pin down
  the module boundaries, the layering, the error envelope, the money representation and
  the migration style. A phase prompt is a tight specification to execute, not an open
  design question. What you need from the model is careful adherence to a long contract,
  which Opus does well.
- The expensive mistakes here are not architectural. They are a missing unique constraint,
  an authorization check on the route instead of in the use-case, a float where minor units
  belong, or a date handled in the server's zone. Those are caught by thinking effort and
  by the evidence tests, not by a bigger model.
- Weekly allowance is a real constraint. A higher tier spends it fast enough that you can
  run out mid-phase, and a phase abandoned halfway is worse than a phase built slightly
  slower, because the repository is left in a state where `pnpm verify` fails and the next
  session has to reconstruct your intent.

Spend the effort where the invariants live. Phases 6 and 7 carry INV-A and INV-B, phase 5
carries INV-C, phases 2 and 3 carry INV-D, and phase 8 carries INV-E. If you are rationing,
ration on phases 1 and 4, which are the most mechanical.

If a phase raises a genuine architectural question the ADRs do not answer, stop and write
the ADR before building. That is a decision worth a fresh session and your full attention,
not something to settle inside a build session.

## The order, and why it is this order

| Phase | Delivers                                      | Depends on            |
| ----- | --------------------------------------------- | --------------------- |
| 0     | Platform foundations                          | —                     |
| 1     | Identity, sessions, MFA, authorization        | 0                     |
| 2     | Organizations, mandates, verification         | 1                     |
| 3     | Properties, units, listings, the publish gate | 2 (authority)         |
| 4     | Search and map                                | 3 (something to find) |
| 5     | Leads, viewings, consented tracking           | 3                     |
| 6     | Rates, availability, holds, bookings          | 3 (units)             |
| 7     | Listing fees, free reservations, ledger       | 6                     |
| 8     | Storefronts, partners, referrals, analytics   | 3, 7                  |

Identity is first because every later authorization decision rests on it. Payments are
late because they are hardest to retrofit and their commercial dependency, the merchant
agreement, runs in parallel.

Phase 7's prompt is [`phase-07-listing-fees.md`](phase-07-listing-fees.md). The earlier
`phase-07-payments-and-ledger.md` assumed guests pay for stays and is kept only as a
record; ADR-0010 explains the change.

**A phase does not start while an earlier phase's invariant lacks evidence.** This is the
rule most likely to be broken under pressure and the one that protects guests and money.

## What every prompt assumes

- `CLAUDE.md` is read. It carries the standards; the prompts do not repeat them.
- `pnpm verify` is the gate. A phase is not done until it passes.
- Requirement IDs come from SRS-PMTP-001. See [`../requirements/srs-reference.md`](../requirements/srs-reference.md).
- The traceability matrix is updated in the same commit as the code.

## Working a phase

1. Read the prompt and the requirement IDs it names.
2. Slice it vertically. One branch per slice, not one branch per phase.
3. For each slice: migration, contracts, domain, use-case, endpoint, authorization, tests.
4. Run `pnpm verify` before every commit.
5. Record invariant evidence where the phase touches one.
6. Close the phase only when the exit evidence listed in the prompt is green.

## Running two sessions at once

Two sessions can work different phases at the same time, and two have already damaged each
other here by not being separated: a merge conflict, a corrupted shared test database and a
killed dev server. The rules below are what makes it safe. A session told to work in
parallel reads this section first and states which separation it has.

**Separate working trees.** A branch is not enough. Each session gets its own
`git worktree`, so neither can see or stage the other's files. Never two sessions in one
checkout.

**Separate databases.** Each session exports its own test database prefix, as slice 6 did
with `pmtp_slice6_*`, and its own Redis database index. Two sessions must never run
`pnpm verify` against one database: the realtime suite runs two processes against a shared
Postgres and Redis, and it will see the other session's rows as its own.

**A reserved migration timestamp block per phase**, assigned before either session starts,
so two sessions never interleave migrations or collide on
`infrastructure/database/migrations/index.ts`. Forward-only means an interleaved order
cannot be fixed afterwards by editing.

**Named ownership of the shared documents.** `docs/requirements/traceability-matrix.md` is
the file two sessions will always collide on. Each session is told which requirement
prefixes it owns and touches no other rows. No session reflows or re-wraps the table:
changing column widths rewrites every line and turns a two-row change into a conflict
across the whole file. The same applies to `docs/architecture/invariants.md`, where each
session edits only its own invariant's section.

**Merge one at a time, never on a stale base.** Whoever is green first merges. The second
then rebases onto the new `main`, re-runs `pnpm verify` on the rebased branch, and waits
for its own CI to pass on that result before merging. A branch that was green before the
other merge proves nothing about the tree after it. Do not merge two pull requests inside
one CI window.

**Nothing changes about the rest.** Never merge red, never push a tag the product owner
did not ask for by version, never weaken a test or an evidence row, and `main` stays
releasable.

## If a prompt is wrong

The prompts were written before the code. Where one is wrong, impossible or more
expensive than it is worth: say so, recommend an alternative, and update the prompt in
the same change. Do not quietly build something else.
