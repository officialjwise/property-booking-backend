# A lost race is refused in its path's words

Fixed on 2026-12-18, after two of `main`'s CI runs failed on races the database won. Three
rows gain evidence: INV-A7, TRK-003 and PLT-030. None changes status. INV-A7 proved that
nothing is double-sold; it did not prove that the request that lost is told so in a stable
code. It does now.

No migration. No contract change: no type changes and no error code is added. A response
changes in one way. On the paths in the table below, a request that loses every attempt
to a concurrent one gets `409` with that path's code, where it used to get `409 CONFLICT`.

## What failed

| Run           | Commit    | Test                                                                    | Expected               | Received                       |
| ------------- | --------- | ----------------------------------------------------------------------- | ---------------------- | ------------------------------ |
| `50330630803` | `4f3440b` | INV-A7, "lets a channel and direct guests race for a lapsed request's…" | 5 `UNIT_UNAVAILABLE`   | `40001` + 4 `UNIT_UNAVAILABLE` |
| `50287307008` | `24f94e7` | "never books an attendee into two viewings at once…" (TRK-003)          | `ATTENDEE_UNAVAILABLE` | `40P01`                        |

In both runs the invariant held: one winner, no overlap. The loser's transaction was
aborted by the engine on every attempt its retry allowed: ten for the stay claim, five
for the calendar. The retry helper then rethrew the driver's error.

- **A use-case's caller got the driver's `QueryFailedError`.** That means a test, a job,
  or an outbox handler. The error carries the statement and its parameters.
- **An HTTP client got `409 CONFLICT`, "The request conflicted with another. Retry it."**
  `AllExceptionsFilter` maps `40001` and `40P01` to that, so no client ever saw a
  SQLSTATE or a statement. But the code was not the path's: a guest who lost the nights
  was told to retry, not that the dates were gone.
- **The statement was printed on every lost attempt.** `QueryLogger` printed it, up to ten
  times per request, to the console in every environment. See "Logging" below.

This defect was known for the calendar. Phase 5's evidence records the deadlock, and phase
7's records it again (1 run in 8) as "a pre-existing defect, for a follow-up (TRK-008)".
This fix is that follow-up. Under the reconciled IDs the calendar is TRK-003; the test
titles still said TRK-008 to TRK-010. _Renamed later on 2026-12-18: see the end._

## What each class means

The two SQLSTATEs are not the same thing. Neither one, on first sight, is a final answer.

**`40001`, serialization failure, on the stay paths (SERIALIZABLE).** CI's server log for
`4f3440b` shows two forms within 25 ms of each other:

- "could not serialize access due to concurrent update". A row this transaction had to
  lock or change was changed after its snapshot, and the change was committed. Something
  committed, but not necessarily a claim on these nights. In the forced tests below it is
  a version bump. In a real race it may be another claimant that ended the same lapsed
  request and was then refused itself.
- "could not serialize access due to read/write dependencies among transactions". This is
  serializable snapshot isolation finding a dangerous structure. PostgreSQL can abort a
  transaction for a conflict with another that later rolls back. It also keeps predicate
  locks at page granularity and may promote them to the whole relation, so two claims
  that never touch the same night can still conflict.
  - Seven backends got this form in one burst: six racers and a channel, of whom at most
    one could win. Most of those aborts were losers aborting losers.

So a `40001` does not mean "someone else took the nights". It means this attempt's view
of the nights could not be serialised with another's. PostgreSQL's documented response is
to run the whole transaction again. A fresh attempt sees what was committed:
`UNIT_UNAVAILABLE` if a claim won, success if none did.

**`40P01`, deadlock, on the viewing calendar (READ COMMITTED).**

- **Every deadlock in CI's log for `24f94e7` sits in the same check.** Each is in an
  `INSERT INTO "viewing_assignments"`, "while checking exclusion constraint". Only
  assignments of the same person over overlapping time wait there. So a deadlock there
  means another request was claiming the same person's time.
- **Which transaction dies is chosen by timing, not by merit.** The one whose
  `deadlock_timeout` expires first runs the check and aborts itself. The survivor may
  still fail, so the deadlock says nothing final. Run again, the victim either meets the
  survivor's committed row (`23P01`, mapped to `ATTENDEE_UNAVAILABLE`) or finds it gone
  and succeeds.
- **The stay paths meet `40P01` too.** The same log shows deadlocks in
  `INSERT INTO bookings` and `UPDATE bookings` in other tests. They are retried within the
  same ten attempts.

## The decision

**Both classes are retried, within a bound, and then refused with the path's own code.**
They differ in why a retry helps: an over-eager abort for `40001`, an arbitrary victim for
`40P01`. They are the same in what exhaustion means. The request contended on every
attempt with other writers of the same nights, booking or calendar, so it is answered as
the loser of that contest.

**The bounds are unchanged.**

| Bound                                  | Value | Why                                                                                                                                                  |
| -------------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stay paths (`STAY_RETRY_ATTEMPTS`)     | 10    | Backoff is `10 × attempt + 0–19` ms, so a loser waits at most about 0.6 s. CI exhausted ten: a higher bound delays every loser and still has a tail. |
| Viewing calendar (`CALENDAR_ATTEMPTS`) | 5     | Each deadlock costs `deadlock_timeout` (1 s) before the engine breaks it, so five bounds a request's wait to about five seconds.                     |
| Other paths                            | 3     | Their default.                                                                                                                                       |

What makes the tail correct is the typed refusal, not a larger bound.

**Mapped by SQLSTATE at the transaction boundary, and only those two.**
`runWithConflictRetry` and `runSerializableWithRetry` (`src/common/database/transaction.ts`)
take the path's refusal (`options.refusal`).

- When the last attempt is aborted with `40001` or `40P01`, they throw that refusal.
  - With none given, they throw `lostToConcurrentRequests()`: `409 CONFLICT` with the
    filter's own message. That is what HTTP already answered, now also what a job or a
    handler receives.
- Any other error leaves unchanged, on the attempt that raised it. There is no catch-all.
- The refusal carries no cause, so the driver's error, its statement and its parameters
  go no further.
- A loop of its own calls `refusingLostConflict(error)` at its exit, with the same rule.
  The fees and subscription loops do, because they also retry a constraint a concurrent
  write tripped.

| Path                                                                                                  | Isolation      | Attempts  | Refused with           | Why                                                              |
| ----------------------------------------------------------------------------------------------------- | -------------- | --------- | ---------------------- | ---------------------------------------------------------------- |
| A hold (`CreateHoldUseCase`)                                                                          | SERIALIZABLE   | 10        | `UNIT_UNAVAILABLE`     | It claims nights                                                 |
| A channel's allocation (`ChannelInventoryEntry.allocate`, INV-A7)                                     | SERIALIZABLE   | 10        | `UNIT_UNAVAILABLE`     | It claims nights                                                 |
| An amendment (`AmendBookingUseCase`)                                                                  | SERIALIZABLE   | 10        | `UNIT_UNAVAILABLE`     | It claims new nights; see "Limits"                               |
| An answer to a request (`DecideReservationUseCase`)                                                   | SERIALIZABLE   | 10        | `STALE_VERSION`        | It changes one booking as it was read (BOOK-025)                 |
| A cancellation (`CancelBookingUseCase`)                                                               | SERIALIZABLE   | 10        | `STALE_VERSION`        | The same                                                         |
| Stay progress (`RecordStayProgressUseCase`)                                                           | READ COMMITTED | 3         | `STALE_VERSION`        | The same                                                         |
| Booking a hold (`CreateBookingUseCase`)                                                               | SERIALIZABLE   | 10        | `CONFLICT`             | Its hold already has the nights, so "unavailable" would be false |
| Releasing a hold or a channel booking, a guest payment event, the expiry jobs, rates, ledger, payouts | as before      | as before | `CONFLICT`             | No code more precise                                             |
| A calendar write: proposing a viewing, proposing a time, assigning                                    | READ COMMITTED | 5         | `ATTENDEE_UNAVAILABLE` | Only a clash waits in that constraint                            |
| Fee and subscription loops (six use-cases, eight exits)                                               | READ COMMITTED | own       | `CONFLICT`             | No code more precise                                             |

## The sweep

Every area the brief named, read for where a transaction can be aborted under concurrency
and whether the abort could reach a caller raw.

- **Reservations and amendments.**
  - Decide, cancel and amend retried and then rethrew raw; they now refuse as in the table.
  - Stay progress did the same, at READ COMMITTED, where only `40P01` can occur.
  - The hold and request expiry jobs now get the typed `CONFLICT`. A run still fails and
    is retried at the next tick, as before.
- **Listing fee periods.** They are written by a fee payment event
  (`ApplyListingFeePaymentUseCase.apply`), invoice issue, disputes and reconciliation.
  - All run at READ COMMITTED, so `40001` cannot occur.
  - Their own loops retried `40P01` and rethrew the driver's error on the last attempt.
    They now throw `CONFLICT`.
  - The lapse job and fee publication run plain transactions with no retry. A `40P01`
    there fails the run with the engine's message, which carries no statement, and the
    filter answers `409 CONFLICT` over HTTP. Not changed.
- **The subscription upgrade and the chargeback.** These are
  `ChangeSubscriptionUseCase`'s loop (`subscriptions.use-cases.ts`) and the subscription
  payment and dispute loop (`subscription-payments.ts`). They are the same case as fees:
  READ COMMITTED, and a raw `40P01` on the last attempt. They now throw `CONFLICT`. So do
  the subscribe loop and the billing job's per-subscription loop.
- **The advertising budget trigger.** Not changed.
  - A delivery is one statement at READ COMMITTED, so `40001` cannot occur.
  - The trigger locks the organization, then the listing, then the campaign. Every
    campaign change locks the organization first (`pmtp_ad_deliveries_charge`,
    `1797100000000-Advertising.ts`). So a delivery cannot deadlock against a change.
  - No retry is added. A `40P01` there would mean the documented lock order is broken, and
    that should fail loudly, not be retried away.
- **Referral attribution.** Not changed.
  - It runs plain reads, then one `INSERT` into `referral_attributions`, with no row lock
    taken before it, at READ COMMITTED.
  - That cannot raise `40001`, and a single lock cannot form a deadlock cycle.
  - `referral_attributions_once` answers a duplicate, as before. It runs as an outbox
    handler, and the outbox retries any failure.

## Logging

| Where                                  | What it logged on this path                                                                          | Now                                                            |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `AllExceptionsFilter`                  | Code, method, path, correlation id; a stack only for a 5xx outside production. A lost race is a 409. | Unchanged                                                      |
| `JobRuns`, the outbox relay            | `error.message`: for a driver error, the engine's sentence, with no statement                        | The refusal's message                                          |
| `QueryLogger` (TypeORM console logger) | `query failed: <statement>` for every failed attempt, parameters dropped, in every environment       | `Database statement lost a race: SQLSTATE 40001`, no statement |

`QueryLogger` writes straight to the console, past the structured logger's redaction. It
is enabled for errors in production too. It never printed parameters. It did print the
statement of every lost attempt, and it now prints none for `40001` or `40P01`.

**Every other failed statement still prints its statement this way**, parameters dropped,
in every environment. The brief limited this change to the two classes, so that is not
changed here. It is recorded for a decision. A statement built with literals inlined,
rather than bound, would put those values in the log.

_Closed later on 2026-12-18, in `database-logging.md`: the logger now writes through the
redacted pino logger, and never prints a statement in production, for any error class._

## Tests

**Forced losses.** Each test makes one request lose every attempt it has, to a real
engine abort, deterministically, and asserts the code it is refused with. These are the
assertions the race tests could not make reliably.

- **The stay paths:** `reservation-inventory.spec.ts`, "a stay path that loses every
  attempt is refused with its own code (INV-A7, BOOK-025)". Five cases:

  | Claimant                                                     | Row it must lock or change first | Refused with       |
  | ------------------------------------------------------------ | -------------------------------- | ------------------ |
  | A channel claiming a lapsed request's nights (INV-A7's race) | The lapsed request               | `UNIT_UNAVAILABLE` |
  | A guest holding a lapsed hold's nights                       | The lapsed hold                  | `UNIT_UNAVAILABLE` |
  | A guest amending into a lapsed hold's nights                 | The lapsed hold                  | `UNIT_UNAVAILABLE` |
  | The front desk answering a request someone keeps writing     | The request                      | `STALE_VERSION`    |
  | A guest cancelling a request someone keeps writing           | The request                      | `STALE_VERSION`    |
  - **How each loses.** Two raw connections take turns holding the row's lock. The
    claimant, at SERIALIZABLE, reaches the row and waits. The next connection queues
    behind it, and the holder writes the row and commits. The engine then aborts the
    claimant with a real `40001` ("concurrent update"). This repeats for exactly
    `STAY_RETRY_ATTEMPTS` rounds.
  - **What each case asserts:**
    - the claimant never waits an eleventh time;
    - its refusal is an `AppError` with the code and `409`, carrying no `driverError`
      and no `query`;
    - it wrote nothing: no allocation or hold of its own, and every request is still
      requested;
    - no two live allocations overlap.

- **The calendar:** `viewings.spec.ts`, "refuses an assignment that loses every attempt
  to a deadlock with ATTENDEE_UNAVAILABLE, never the driver's 40P01".
  - **How it loses.** A raw connection holds an uncommitted assignment of the same agent
    over part of the hour, and the assignment's insert waits on it. The connection then
    inserts another overlapping assignment, which waits on the assignment's row. The
    engine aborts the one that waited first, which is the assignment, with a real
    `40P01`.
  - **Five rounds.** Each of the connection's rows takes its own ten minutes, so they
    never clash with each other.
  - **What it asserts:** the same as each stay case, and no assignment written.

- **The two race tests are unchanged.** They still demand exactly one winner and every
  loser's code. They held only when retries happened to resolve in time; the forced tests
  show the code holds when they do not.

**Unit.**

- `transaction.spec.ts`:
  - the path's refusal on exhaustion;
  - the default `CONFLICT`;
  - another error on the last attempt keeping its path, with the refusal never called;
  - no refusal when an attempt succeeds;
  - the serializable form;
  - `refusingLostConflict`.
- One test was rewritten. It pinned "gives up after the attempts allowed, with the
  engine's own error", which is the defect itself; it now pins the refusal.
- `query-logger.spec.ts`:
  - a lost race prints neither its statement nor its parameters;
  - every other failure still takes the parent's path;
  - nothing is printed when query errors are off.

## Mutation run

Each mutation was applied alone, its tests run, and the source restored
(by a throwaway runner, not committed; the counts are vitest's own).

| #   | Mutation                                                 | Tests run                            | With the mutation | What they received                              |
| --- | -------------------------------------------------------- | ------------------------------------ | ----------------- | ----------------------------------------------- |
| M01 | Drop the mapping: the helper rethrows the driver's error | the five forced stay losses          | 5 of 5 fail       | `QueryFailedError: could not serialize access…` |
| M01 | The same                                                 | the forced calendar loss             | 1 of 1 fails      | `QueryFailedError: deadlock detected`           |
| M01 | The same                                                 | `transaction.spec.ts`                | 3 of 9 fail       | the driver's error instead of the refusal       |
| M02 | Drop the channel allocation's refusal                    | the channel against a lapsed request | 1 of 1 fails      | `CONFLICT`, not `UNIT_UNAVAILABLE`              |
| M03 | Drop the hold's refusal                                  | the guest against a lapsed hold      | 1 of 1 fails      | `CONFLICT`, not `UNIT_UNAVAILABLE`              |
| M04 | Drop the amendment's refusal                             | the amendment against a lapsed hold  | 1 of 1 fails      | `CONFLICT`, not `UNIT_UNAVAILABLE`              |
| M05 | Drop the answer's refusal                                | the front desk's answer              | 1 of 1 fails      | `CONFLICT`, not `STALE_VERSION`                 |
| M06 | Drop the cancellation's refusal                          | the guest's cancellation             | 1 of 1 fails      | `CONFLICT`, not `STALE_VERSION`                 |
| M07 | Drop the calendar's refusal                              | the forced calendar loss             | 1 of 1 fails      | `CONFLICT`, not `ATTENDEE_UNAVAILABLE`          |
| M08 | Retry one attempt more than the bound (`>` for `>=`)     | the channel against a lapsed request | 1 of 1 fails      | the claimant waited an eleventh time            |
| M09 | `refusingLostConflict` returns the driver's error        | `transaction.spec.ts`                | 1 of 9 fails      | the driver's error                              |
| M10 | `QueryLogger` treats a lost race like any other failure  | `query-logger.spec.ts`               | 1 of 3 fails      | the statement printed                           |

Ten mutations, twelve runs, every run failed. Restored, the same tests pass:
the five forced stay losses 5 of 5, inside `reservation-inventory.spec.ts` at 39 of 39;
the forced calendar loss 1 of 1, inside `viewings.spec.ts` at 11 of 11;
`transaction.spec.ts` 9 of 9; `query-logger.spec.ts` 3 of 3.

## Runs before the pull request

On one machine, one database suite at a time:

| Suite                             | Tests       |
| --------------------------------- | ----------- |
| `reservation-inventory.spec.ts`   | 39 passed   |
| `viewings.spec.ts`                | 11 passed   |
| `stay-inventory.spec.ts`          | 26 passed   |
| `listing-fees.spec.ts`            | 19 passed   |
| `listing-fee-periods.spec.ts`     | 16 passed   |
| `listing-fee-chargebacks.spec.ts` | 24 passed   |
| `fee-reconciliation.spec.ts`      | 9 passed    |
| `subscriptions.spec.ts`           | 25 passed   |
| `subscription-endings.spec.ts`    | 79 passed   |
| `advertising-budget.spec.ts`      | 9 passed    |
| `referrals.spec.ts`               | 15 passed   |
| The whole unit suite, 99 files    | 2809 passed |

CI runs every suite on a clean checkout, and is the authority.

## Limits

- **`UNIT_UNAVAILABLE` on exhaustion can be pessimistic.** If every transaction a
  claimant lost to was itself refused, the nights may be free when it is told they are
  not. The refusal changes nothing, and the guest's next attempt succeeds. That is the
  safe direction: a wrong refusal costs a retry, a wrong sale costs INV-A.
- **An amendment contends on two things.** It locks its booking, then claims new nights,
  and it is refused `UNIT_UNAVAILABLE` whichever it lost on. Losing ten attempts in a row
  on one booking's row, rather than on contested nights, is not a case anyone has seen.
- **Not forced by a test:**
  - Stay progress's `STALE_VERSION`. At READ COMMITTED only a deadlock can abort it, and
    no deterministic interleaving was written.
  - The fee and subscription loops' `CONFLICT`, which `refusingLostConflict`'s unit test
    covers. _Forced later on 2026-12-18: see the end._
  - The paths that refuse with the default `CONFLICT`.
- **Not taken: one lock per attendee or unit.** That would remove the calendar's
  deadlocks and most serialization aborts before they happen. It changes how the stay
  path is serialised (ADR-0002), which an error-handling fix should not.

## Later on 2026-12-18: the fee and subscription loops, forced

_The "Not forced by a test" limit above named the fee and subscription loops. They are now
forced. Stay progress's `STALE_VERSION` is still not forced._

Each fee and subscription path that writes money runs at READ COMMITTED in a retry loop
of its own, and throws `refusingLostConflict(error)` at the loop's exit. READ COMMITTED
never raises `40001`, so the only race the engine can make these loops lose is a deadlock
(`40P01`). `test/integration/money-lost-races.spec.ts` makes each one lose every attempt
to a real deadlock, and asserts what it is refused with.

### How each loses

A rival connection, inside one transaction:

1. holds a lock the path needs late in its transaction (Y below). Each attempt takes its
   early locks (X), then waits on the rival;
2. as soon as the attempt waits, asks inside a savepoint for X. Each waits on the other.
   The engine aborts the attempt with `40P01`, and grants the rival;
3. rolls back to the savepoint, which gives X up for the next attempt.

This repeats for exactly the path's attempt budget, read from the code's own constant.
The attempts are then exhausted, and the path does not wait again.

**Which backend the engine aborts.** In a cycle of two, the engine aborts the backend
whose deadlock check runs first. Each backend's check runs once, a `deadlock_timeout`
(1 s by default) after it began to wait, and never again during that wait.

The first version closed the cycle from the test process, polling every 10 ms. In its
first run of the eight, the dispute test's rival was aborted instead. Six reruns of that
test passed. Closing the cycle faster, from inside the server, lost 4 of 8. The engine's
report for those runs showed a plain cycle between the two transactions, with the
attempt's wait 3 to 46 ms old: the two one-second checks fired within milliseconds of
each other, and either backend could be aborted.

The rival now sets its own `deadlock_timeout` to 20 s, so its check never runs first. It
also closes the cycle inside the server, in one round trip, as soon as the attempt
waits, so the cycle exists before the attempt's check runs. Setting `deadlock_timeout`
needs a superuser. The test role is one, locally and in CI.

Three runs of the whole spec then passed: 24 of 24.

The two forced tests from the first change, the stays and the calendar, still close the
cycle from the test process with the rival on the default timeout. They are exposed to
the same tie. They have not failed in CI, and they are not changed here.

_Corrected on 2026-12-19, at the end: only the calendar was exposed. The stays lose to a
`40001` at the holder's commit, which no deadlock check decides._

### The eight paths

| Path                                          | Attempts                    | The attempt holds (X)                     | It waits on (Y)                                              |
| --------------------------------------------- | --------------------------- | ----------------------------------------- | ------------------------------------------------------------ |
| Fee payment (`ApplyListingFeePaymentUseCase`) | `APPLY_ATTEMPTS` (5)        | the invoice it marked paid                | the rival's uncommitted event of the same provider and id    |
| Fee dispute (`ApplyListingFeeDisputeUseCase`) | `APPLY_ATTEMPTS` (5)        | the key of the dispute it opened          | the rival's uncommitted event of the same provider and id    |
| Fee invoice (`IssueListingFeeInvoiceUseCase`) | `ISSUE_ATTEMPTS` (5)        | the open invoice it voided, to replace it | the fee the new invoice names, locked by the rival           |
| Fee reconciliation run                        | `RUN_ATTEMPTS` (3)          | the first settlement line it wrote        | the rival's uncommitted second line of the same key          |
| Subscribe (`SubscribeUseCase`)                | `SUBSCRIPTION_ATTEMPTS` (5) | the organization                          | the plan version the subscription names, locked by the rival |
| Subscription payment                          | `SUBSCRIPTION_ATTEMPTS` (5) | the subscription                          | the plan version the month it grants names                   |
| Upgrade (`ChangeSubscriptionUseCase`)         | `SUBSCRIPTION_ATTEMPTS` (5) | the organization and the subscription     | the dearer plan version it puts in force                     |
| Subscription billing step                     | `SUBSCRIPTION_ATTEMPTS` (5) | the subscription                          | the plan version the next month's invoice names              |

The four attempt budgets in the fee use-cases were module-private, and are now exported,
so each test counts rounds against the constant the code uses.

**What each asserts:**

- each round, the attempt waited on the rival, and the rival, not the attempt, was
  granted;
- after the last round, nothing waits on the rival again;
- the refusal is an `AppError` with `CONFLICT` and `409`, carrying no `driverError` and
  no `query`;
- it wrote nothing:
  - the fee payment: the invoice still `issued`, no period, no posting, no event;
  - the dispute: no dispute, no event;
  - the invoice: only the open invoice, still `issued`;
  - the reconciliation: no run and no settlement line;
  - subscribing: no subscription and no invoice;
  - the subscription payment: the invoice still `issued`, no month, no event, no posting;
  - the upgrade: the plan and the scheduled plan unchanged, no upgrade row of either kind;
  - the billing step: the subscription's invoices exactly as before.

**The billing step.** It runs inside `SubscriptionBillingJob.run()`, which records a
failed run as a message in `job_runs`. The test replaces `JobRuns.record` for that one
run with a call to the work itself, so the refusal reaches the assertion rather than a
string. Nothing in the path is replaced.

### Mutation run

Each mutation was applied alone, its forced test run, and the source restored (by the
same throwaway runner; the counts are vitest's own).

| #   | Mutation                                                 | Test run                        | With the mutation | What it received                      |
| --- | -------------------------------------------------------- | ------------------------------- | ----------------- | ------------------------------------- |
| F01 | The fee payment's exit rethrows the driver's error       | the forced fee payment          | 1 of 1 fails      | `QueryFailedError: deadlock detected` |
| F02 | The fee dispute's exit, the same                         | the forced dispute              | 1 of 1 fails      | `QueryFailedError: deadlock detected` |
| F03 | The fee invoice's exit, the same                         | the forced invoice              | 1 of 1 fails      | `QueryFailedError: deadlock detected` |
| F04 | The reconciliation run's exit, the same                  | the forced reconciliation       | 1 of 1 fails      | `QueryFailedError: deadlock detected` |
| F05 | Subscribing's exit, the same                             | the forced subscription         | 1 of 1 fails      | `QueryFailedError: deadlock detected` |
| F06 | The plan change's exit, the same                         | the forced upgrade              | 1 of 1 fails      | `QueryFailedError: deadlock detected` |
| F07 | The subscription payment's exit, the same                | the forced subscription payment | 1 of 1 fails      | `QueryFailedError: deadlock detected` |
| F08 | The billing step's exit, the same                        | the forced billing step         | 1 of 1 fails      | `QueryFailedError: deadlock detected` |
| F09 | The fee payment retries one attempt more than its budget | the forced fee payment          | 1 of 1 fails      | the payment waited a sixth time       |

Nine mutations, nine runs, every run failed. Restored, the spec passes 8 of 8.

### Runs before the pull request

On one machine, one database suite at a time:

| Suite                           | Tests                                          |
| ------------------------------- | ---------------------------------------------- |
| `money-lost-races.spec.ts`      | 8 passed, in each of four runs                 |
| `viewings.spec.ts`              | 11 passed, with the two titles renamed (below) |
| The whole unit suite, 101 files | 2815 passed                                    |

CI runs every suite on a clean checkout, and is the authority.

### The calendar's test titles

The calendar's two race tests cited TRK-008, a reconstructed ID. In the matrix TRK-008
is cancellation reasons, and the calendar is TRK-003.

- "never books an attendee into two viewings at once, however the requests interleave"
  cited TRK-008 to TRK-010. It now cites TRK-003 and TRK-009, for the assignment history
  it checks survives a cancellation. It checks nothing of TRK-010's eligibility, which
  "back-to-back viewings do not clash; an unlicensed member only ever attends second"
  proves.
- "refuses an assignment that loses every attempt to a deadlock…" cited TRK-008. It now
  cites TRK-003.
- Four source comments citing TRK-008 for the calendar now cite TRK-003:
  `viewing.use-cases.ts` (two), `viewing-support.ts` and `all-exceptions.filter.ts`.
  Where one also cited TRK-009 and TRK-010, for the assignment, it still does.

Left as they are:

- **The `ATTENDEE_UNAVAILABLE` comment in `packages/contracts`** still says TRK-008. It
  ships in the published types, so it changes with the next change to the contracts.
- **Other viewing test titles still cite reconstructed IDs,** outside this change
  (_renamed on 2026-12-19, at the end; there were five, and two more in
  `viewing-lifecycle.spec.ts`_):
  - "is asked for after an enquiry… (TRK-001 to TRK-003)";
  - "is confirmed only by the side that did not suggest the time (TRK-004 to TRK-006)";
  - "back-to-back viewings do not clash… (TRK-009, TRK-010)". The matrix cites it for
    TRK-003's back-to-back case.
- **Dated evidence that quotes TRK-008** (phase 5's calendar heading, phase 7's records)
  is a record of what was written then. The reconciliation file explains those IDs.

## 2026-12-19: the calendar's forced test made certain, and the viewing titles

### What was exposed, corrected

The section above says the stays' and the calendar's forced tests were exposed to the
deadlock tie. **Only the calendar's was.** The stays' tests never make a deadlock. Each
round, the holder writes the contested row and commits, and the claimant, at
SERIALIZABLE, was waiting on that row. The engine aborts it with `40001` ("could not
serialize access due to concurrent update") as it wakes. No deadlock check runs, and
there is no victim to choose. They are unchanged.

### Could a forced test pass while proving nothing?

No: being the wrong victim fails the test. If the engine aborts the rival instead of the
request under test, the rival's own statement throws, and the test fails red. It cannot
go on to a pass.

To show it, the rival was made the victim on purpose, by giving it a `deadlock_timeout`
of 10 ms, so its check always runs first:

| Run                                                    | Tests | Result  | What failed them                                          |
| ------------------------------------------------------ | ----- | ------- | --------------------------------------------------------- |
| `main` at `6f0b9d1`: the calendar's forced test        | 1     | 1 fails | the rival's insert: `deadlock detected`                   |
| `main` at `6f0b9d1`: `money-lost-races.spec.ts`        | 8     | 8 fail  | the rival's statement: `deadlock detected`                |
| This change: the calendar's forced test, on the helper | 1     | 1 fails | the same                                                  |
| This change: `money-lost-races.spec.ts`, on the helper | 8     | 8 fail  | each on the rival's own `deadlock detected`, nothing else |

So the tie this section described could make the calendar test fail when the code was
right: a false red. It could not make it pass when the code was wrong.

### The calendar's forced test, tightened

The forcing is now one helper, `loseEveryAttempt` in `test/support/lost-races.ts`, used
by the calendar's test and by all eight in `money-lost-races.spec.ts`.

- **The rival never checks first.** Its `deadlock_timeout` is 20 s. The request under
  test keeps the default second.
- **The cycle exists by the time the request checks.** The rival waits, inside the
  server, for the request to block on it, and then asks for the request's lock in the
  same round trip. No client latency or pause comes between.
- **A failure part way leaves nothing running.** The helper waits for the request to
  settle before it returns, so it never runs on into the next test.
  - In the first run of the rival-as-victim check above, it did run on. The billing test
    then failed in its setup with a `QueryFailedError`, from the upgrade test's
    leftover request.
  - That run still failed, as it should. The second run, after the fix, failed each test
    on its own statement.

**What is left to timing.** The request must block on the rival, and the rival must ask
for the request's lock, within the request's one second. Both happen inside the server
within milliseconds. If the server stalled for longer than that second between them,
the request's check would find no cycle, and the rival's, 20 s later, would abort the
rival. The test would then fail red after 20 s. It would never pass.

### Mutation run, repeated

Each mutation was applied alone, its forced test run on the tightened helper, and the
source restored:

| #          | Mutation                                       | Before this change                                       | Now      |
| ---------- | ---------------------------------------------- | -------------------------------------------------------- | -------- |
| M01        | The helper rethrows the driver's error (stays) | 5 of 5 fail, `could not serialize access…`               | the same |
| M01        | The same (calendar)                            | 1 of 1 fails, `deadlock detected`                        | the same |
| M02 to M06 | Each stay path's refusal dropped               | 1 of 1 fails each, `CONFLICT` not the path's code        | the same |
| M07        | The calendar's refusal dropped                 | 1 of 1 fails, `CONFLICT` not `ATTENDEE_UNAVAILABLE`      | the same |
| M08        | One attempt more than the bound                | 1 of 1 fails, the claimant waited an eleventh time       | the same |
| F01 to F08 | Each fee and subscription exit rethrows        | 1 of 1 fails each, `deadlock detected` not an `AppError` | the same |
| F09        | The fee payment retries past its budget        | 1 of 1 fails, it waited a sixth time                     | the same |

Eighteen mutations, eighteen runs, every one failing in the way it failed before.
**Tightening the abort changed nothing the mutation run shows.** The tests were passing
for the reason they were written for. Restored:

- `viewings.spec.ts`: 11 of 11;
- `money-lost-races.spec.ts`: 8 of 8;
- `reservation-inventory.spec.ts`: 39 of 39.

### The viewing titles

Every viewing test title was read against the matrix: the statement each ID makes, and
the tests each row cites. Seven still cited reconstructed IDs.

| Test                                                                                                    | Cited              | Now                | Why                                                                                       |
| ------------------------------------------------------------------------------------------------------- | ------------------ | ------------------ | ----------------------------------------------------------------------------------------- |
| is asked for after an enquiry, at a future time on the property's clock, one open at a time             | TRK-001 to TRK-003 | TRK-001, TRK-005   | requested against a lead; stored and judged in the property's zone                        |
| is confirmed only by the side that did not suggest the time                                             | TRK-004 to TRK-006 | TRK-002, TRK-003   | requested, proposed, confirmed; nobody confirms a viewing with no assignee                |
| back-to-back viewings do not clash; an unlicensed member only ever attends second                       | TRK-009, TRK-010   | TRK-003, TRK-010   | the matrix cites it for TRK-003's back-to-back case and for TRK-010                       |
| records travel by hand, moves forward only, holds no position, and keeps every event                    | TRK-011 to TRK-014 | TRK-012 to TRK-015 | discrete events, by hand, check-in advisory, append-only; TRK-011 is `tracking.spec.ts`'s |
| completes only once it has started, and is cancelled with a reason; ended viewings free their attendees | TRK-002, TRK-015   | TRK-002, TRK-008   | the matrix cites it for TRK-008, "is cancelled with a reason"                             |
| `viewing-lifecycle.spec.ts`: the viewing lifecycle                                                      | TRK-003 to TRK-015 | TRK-002            | the states; the matrix cites the file for TRK-002                                         |
| `viewing-lifecycle.spec.ts`: moves forward with travel and never back                                   | TRK-011, TRK-012   | TRK-002, TRK-012   | travel moves the viewing's state; TRK-011 is reassignment                                 |

The other titles in `viewings.spec.ts` cite IDs whose statements they prove, and are
unchanged. No matrix row changed: each cites tests by what they show, not by title.

Left as decided: the `ATTENDEE_UNAVAILABLE` comment in `packages/contracts` still says
TRK-008. It changes with the next change to the contracts, because touching the package
means a version and a release. The tracking titles were checked only for IDs that
exist: every one does. They were not read clause by clause.

## 2026-12-19: re-run under the parallel integration suite

The integration suite now runs its files in parallel, one database per worker. Every
mutation recorded for INV-A's database guards and for the forced lost races was run
again, on `main`'s one-database harness and on the split, on CI's runner. Each was
caught on both, with the same count, and the controls were clean. No test or evidence
here changed. The record: `parallel-integration-suite.md`.
