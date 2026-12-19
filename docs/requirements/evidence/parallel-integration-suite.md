# The integration suite in parallel, one database per worker (2026-12-19)

What the split of the integration suite into parallel workers was checked against, and
what it showed. The change is to the test harness alone: no test, assertion, constraint
or invariant evidence changed. How the lanes work is in
`docs/engineering/testing-strategy.md`.

## The risk this answers

The integration suite holds INV-A's concurrent-transaction proofs and the forced lost
races of #90 and #92. They contend on purpose: exclusion constraints, serialization
failures, deadlocks, two transactions after the same nights. A race that silently stops
contending looks exactly like a pass. So the split is accepted only if every mutation
that the old one-database harness caught is still caught under the split, with other
workers running beside it.

## How it was checked

**Where.** On GitHub's `ubuntu-latest` runner, the class CI's Tests job runs on. A
throwaway branch, `chore/mutation-runs-parallel-split` (never merged), carried a one-off
workflow: run 50471033545, at commit `a371d42` on top of this change's `4fc7614`. Each
job checked out the branch, applied one mutation inside its own checkout, ran it, and
uploaded what vitest reported. Nothing mutated is committed anywhere. The local machine
was not used for evidence: it was deep in swap, and a run starved there cannot be told
apart from an isolation failure.

**Two harnesses for each mutation.**

- **Before:** `main`'s harness at `72f01f3`. One database, one file at a time. The target
  test was run alone, filtered by name, as the original mutation runs were.
- **After:** this split. Four workers, the target spec run whole, beside the
  concurrency-heavy files: `subscription-endings`, `listing-fee-chargebacks` and
  `stay-inventory`, less whichever is the target. Every other worker ran its own races on
  its own database while the target ran.

**The guards.** A throwaway global setup ran after the real one. It dropped the named
guards in every database the run created and recorded which were left in each. Before:
one database. After: all four worker databases, each confirmed by `pg_trigger` and
`pg_constraint`.

**Counted** by a script over each job's JSON report, one line per job: the mutation, the
harness, caught or survived. A source mutation is caught when any of its target tests
fails. A guard set is caught when any test in the two INV-A specs fails. A control is
clean when none does.

## INV-A: the database guards dropped

`reservation-inventory.spec.ts` (39 tests) and `stay-inventory.spec.ts` (26), failed of
total:

| Guards dropped                     | Before: reservation | Before: stay | After: reservation | After: stay | Verdict, both |
| ---------------------------------- | ------------------- | ------------ | ------------------ | ----------- | ------------- |
| Nothing (control)                  | 0 / 39              | 0 / 26       | 0 / 39             | 0 / 26      | clean         |
| All three                          | 34 / 39             | 21 / 26      | 34 / 39            | 21 / 26     | caught        |
| `inventory_allocations_guarded`    | 27 / 39             | 17 / 26      | 27 / 39            | 18 / 26     | caught        |
| `inventory_allocations_no_overlap` | 3 / 39              | 2 / 26       | 3 / 39             | 2 / 26      | caught        |
| `bookings_no_overlap_excl`         | 7 / 39              | 3 / 26       | 7 / 39             | 3 / 26      | caught        |

Ten guard mutations, ten caught. The counts are the same before and after, except one
test.

- **The one difference fails more, not less.** With the allocation trigger dropped, the
  stay spec's "a high-concurrency confirmation loop refuses the second of two overlapping
  confirmations racing at a barrier, by `bookings_no_overlap_excl` alone" passed before
  and failed after, with `deadlock detected`. Under that mutated schema, its two raw
  barrier transactions can deadlock rather than meet the constraint, depending on timing.
  It passes on both harnesses with every guard in place.
- **All three dropped leaves 5 of 39 and 5 of 26 passing.** Those tests do not test
  non-overlap. Phase 6 recorded the same five in the stay spec, at "21 failed, 5 passed".

## The forced lost races (#90, #92) and the rival as victim

Failed of the target tests, by mutation:

| #          | Mutation                                       | Before     | After      | Verdict, both |
| ---------- | ---------------------------------------------- | ---------- | ---------- | ------------- |
| S00        | None (control, all 14 target tests)            | 0 / 14     | 0 / 14     | clean         |
| M01        | The helper rethrows the driver's error (stays) | 5 / 5      | 5 / 5      | caught        |
| M01        | The same (calendar)                            | 1 / 1      | 1 / 1      | caught        |
| M02        | The channel allocation's refusal dropped       | 1 / 1      | 1 / 1      | caught        |
| M03        | The hold's refusal dropped                     | 1 / 1      | 1 / 1      | caught        |
| M04        | The amendment's refusal dropped                | 1 / 1      | 1 / 1      | caught        |
| M05        | The front desk's answer's refusal dropped      | 1 / 1      | 1 / 1      | caught        |
| M06        | The cancellation's refusal dropped             | 1 / 1      | 1 / 1      | caught        |
| M07        | The calendar's refusal dropped                 | 1 / 1      | 1 / 1      | caught        |
| M08        | One attempt more than the bound                | 1 / 1      | 1 / 1      | caught        |
| F01 to F08 | Each fee and subscription exit rethrows        | 1 / 1 each | 1 / 1 each | caught        |
| F09        | The fee payment retries past its budget        | 1 / 1      | 1 / 1      | caught        |
| V03        | The rival made the victim (calendar)           | 1 / 1      | 1 / 1      | caught        |
| V04        | The rival made the victim (`money-lost-races`) | 8 / 8      | 8 / 8      | caught        |

Twenty source mutations, forty runs, every one caught on both harnesses, with the same
count. V03 and V04 give the rival a 10 ms `deadlock_timeout`, so the engine aborts the
rival instead of the request under test. Both still fail red under the split: a wrong
victim cannot become a pass beside other workers.

**No mutation that the old harness caught survives under the split.**

## The whole suite, timed

Each a whole `vitest run` of the integration suite on the split, on its own runner, at
the same commit. The wall clock includes the global setup, which migrates every worker's
database at once, and the teardown.

| Workers | Wall clock | Tests               | Setup, teardown, start-up | Sum of file times | Peak connections |
| ------- | ---------- | ------------------- | ------------------------- | ----------------- | ---------------- |
| 3       | 687 s      | 1,380 of 1,380 pass | 41 s                      | 1,748 s           | 26               |
| 4       | 750 s      | 1,380 of 1,380 pass | 51 s                      | 2,437 s           | 29               |
| 6       | 567 s      | 1,380 of 1,380 pass | 51 s                      | 2,740 s           | 41               |
| 8       | 716 s      | 1,380 of 1,380 pass | 59 s                      | 4,628 s           | 45               |

The old harness's job in that run was cancelled before it finished. Its figure is CI's
own record instead: the integration step of the last 14 green CI runs took 17.4 to 33.8
minutes, median about 25.5. Pull request #95's own Tests job ran the step in 12 min 9 s,
at four workers.

**Where the time goes.**

- **The runner's four cores are the limit, not the files.** The sum of file times
  rises with every worker: 1,748 s at three, 4,628 s at eight. Each file runs slower
  when more run beside it, so wall clock barely moves past three workers. Six was
  fastest in this run, by about three minutes. One run per count is too few to call that
  a trend, so the default stays at one per core, up to four.
- **The floor is `subscription-endings.spec.ts`.** It takes 223 s at four workers, 87 s
  alone. Then come `reservation-inventory` at 117 s, `advertising` at 92 s,
  `subscriptions` at 80 s and `stay-inventory` at 73 s.
- **Setup and teardown cost 41 to 59 s,** mostly migrating every worker's database at
  once.

**Connections.** The peak was 29 at four workers and 45 at eight, against PostgreSQL's
default of 100.

## What this cost

Run 50471033545 had 57 jobs: 52 mutation jobs (26 mutations on two harnesses) and five
whole-suite timings. It used 190 runner minutes: 127 for the mutation jobs, a mean of
2.4 and a longest of 4, and 63 for the timings. Wall clock was 15 minutes.

## To run it again

A change to the harness runs the same check again. Take the workflow and `.mutation/`
from `chore/mutation-runs-parallel-split` onto a new throwaway branch on top of the change,
and push it. It runs on push to that branch, and never on `main` or a pull request. Read
the one-line-per-job tally, not each job's log.
