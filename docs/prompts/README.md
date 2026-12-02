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
| 7     | Payments, ledger, refunds                     | 6                     |
| 8     | Storefronts, partners, referrals, analytics   | 3, 7                  |

Identity is first because every later authorization decision rests on it. Payments are
late because they are hardest to retrofit and their commercial dependency, the merchant
agreement, runs in parallel.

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

## If a prompt is wrong

The prompts were written before the code. Where one is wrong, impossible or more
expensive than it is worth: say so, recommend an alternative, and update the prompt in
the same change. Do not quietly build something else.
