# Phase 6 evidence: rate plans, availability, holds and bookings

Prompt: [`../../prompts/phase-06-rates-availability-booking.md`](../../prompts/phase-06-rates-availability-booking.md).
Requirements: RATE-001 to RATE-034, BOOK-001 to BOOK-042. Carried in from phase 5:
LEAD-001 (the short-stay refusal) and PROP-037 (the booking ground).
Invariants: INV-A1 to INV-A7 (all new), INV-B1 and INV-B5. ADR-0002 is the mechanism.

## Read this first

### INV-A is proven by concurrent transactions, and the proof is shown to fail without the database

A sequential test passes against an application check as happily as against a
constraint, so it proves nothing about double-selling. Every INV-A proof here runs real
transactions on PostgreSQL **at the same time**, in three forms:

1. **Use-case races.** Guests race the real hold, book and pay path with
   `Promise.allSettled`, each on its own pooled connection, retried as production
   retries.
2. **Barrier races.** Separate raw connections each open a transaction and wait until
   all are open, then write at once, past every use-case. Only the database is in the
   way.
3. **Forced interleavings** (new in this phase's last pass). The first writer takes the
   nights and does **not** commit. The second then runs the check an application would
   run, and it finds the nights free, because the first writer's change is invisible to
   it. The second writes anyway, and the test sees it, in `pg_stat_activity`, waiting on
   the first. If the first commits, the database refuses the second; if the first rolls
   back, the second succeeds. The answer is decided at the first writer's commit, which
   no check made beforehand can know. This is run once for each of the three database
   layers on its own.

**The mutation run.** To show the tests would catch an application-only design, the
three database guards were dropped inside a test run (the allocation trigger with its
counted decrement, `inventory_allocations_no_overlap` and `bookings_no_overlap_excl`)
and the whole INV-A suite run against what was left:

```
Tests  21 failed | 5 passed (26)
```

Every race in INV-A1, A2, A3, A5, A6 and A7 failed. The five that still passed do not
test non-overlap: the two INV-A4 expiry tests (they rest on the hold guard, which was
kept), RATE-017's capacity check constraint (kept), and INV-B1 and INV-B5 (money). The
forced interleavings failed with `backend … never waited on the first writer`: with the
guards gone, nothing in the database made the second writer wait, so it went straight
through. The mutation was a temporary copy of the spec, deleted after the run; nothing
of it is committed.

### One deliberate departure from ADR-0002's SQL

ADR-0002 writes the single-unit constraint as
`EXCLUDE USING gist (unit_id WITH =, daterange(...) WITH &&) WHERE (status IN ('confirmed', 'in_stay'))`.
Applied as written to a pooled unit, that constraint would forbid the overlapping
bookings a pool exists to take. The shipped constraint adds one term:
`WHERE (exclusive AND status IN ('confirmed', 'in_stay'))`.

- `exclusive` is set **by trigger, from `units.capacity = 1`**, on insert. A caller
  cannot write it and cannot change it afterwards (`pmtp_bookings_guard`).
- A pool is bounded instead by ADR-0002's own pooled mechanism: the conditional
  decrement on `availability_days` under `availability_days_count_within_capacity`.
- A unit's capacity can be changed later by `PATCH /units/{unitId}`. The `exclusive`
  flag on rows already written does not follow it, but the counted decrement does: it
  runs for every unit, single or pooled, on every allocation. So whatever a unit's
  capacity history, a date never gives more than its count. The exclusion constraints
  are a second and third layer on top of that, and each is proven to hold alone.

The ADR's decision (correctness lives in PostgreSQL, by an exclusion constraint for
single units and a counted decrement for pools) is unchanged, so its status is
unchanged. This note is the record of the predicate.

### What phase 6 does not close

- **BOOK-031 is `in-progress`.** An amendment to a cheaper stay refunds the difference
  under the captured policy. An amendment to a dearer stay is refused
  (`AMENDMENT_REQUIRES_PAYMENT`) with no side effect, because collecting the difference
  needs payments (phase 7).
- **BOOK-039 and BOOK-042 are `in-progress`.** Both texts are reconstructed (†), and the
  phase 7 prompt names both with "the booking side of confirmation and refunds", so the
  readings built here (a guest cannot cancel a finished stay; reconciliation readable by
  finance only) may not be the SRS's. Phase 7 settles them.
- **BOOK-019 and BOOK-041 are verified against the sandbox adapter only.** Phase 7 names
  them again and proves them against the provider.
- **SEA-005 stayed `in-progress` at this phase's close** (closed since: phase 4's evidence, at its end). Phase 6 built the dated inventory and the server price
  a dated search needs; search does not use them yet.
- **INV-D4 stays `in-progress`.** Its bookings half is proven here (a confirmed stay, its
  nights and its address survive the listing organization's suspension); partner feeds
  are phase 8.
- **Pay-later (DEC-16) and security deposits (DEC-17) are not built**, as the prompt
  requires.
- **The night explanation is not an internal-only route.** RATE-006's
  `GET /rate-plans/{ratePlanId}/nights/{date}` is an ordinary documented route, readable
  by the unit's own organization (`RatePlanRead`) and by platform staff. Nothing a
  stranger can read is in it.
- **The reaper's schedule wiring is untested.** `HoldExpiryJob.run()` is proven (INV-A4,
  INV-B5); the `@Interval` tick that calls it, and its skip when the process is API-only,
  are not.

## What was built

| Slice                 | Module     | What a client can do                                                                                                           |
| --------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Cancellation policies | `rates`    | keep versioned policies, in full text and tiers; a change is a new version                                                     |
| Rate plans            | `rates`    | price a unit by night with overrides (date, weekday, season), charges and an occupancy basis; explain how a night resolved     |
| Taxes                 | `rates`    | finance staff keep taxes by country, inclusive or additive, from a date; retire one                                            |
| Calendar              | `rates`    | open, close and restrict dates in a range, atomically; the public sees only "can be had" or not                                |
| Quotes and holds      | `bookings` | quote a stay on the server; hold it for 15 minutes; release it                                                                 |
| Bookings              | `bookings` | book a hold, pay through the sandbox, be confirmed by a verified event; see the receipt, the events and the cancellation terms |
| Changes               | `bookings` | cancel under the captured policy, amend dates, record arrival, departure or no-show; finance reads reconciliation              |
| Channel entry         | `bookings` | `ChannelInventoryEntry`, the internal entry point the phase 8 channel adapter must use (INV-A7). No HTTP route                 |

**Migrations**, hand-written and new. No shipped migration was edited.

| Migration                            | Tables                                                                                                                                                     |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `1796380000000-RatesAndAvailability` | `cancellation_policies`, `rate_plans`, `tax_rules`, `availability_days`                                                                                    |
| `1796390000000-StayBookings`         | `stay_quotes`, `stay_holds`, `bookings`, `inventory_allocations`, `booking_events`, `payment_intents`, `payment_events`, `refunds`, `reconciliation_items` |

Both were applied to a fresh database (every integration run rebuilds its database from
the migrations, `test/global-setup-db.ts`) and to a populated one: a copy of a local
database filled by a full Postman run (3 listings, 2 units, 17 users), last migrated
before phase 5. `pnpm db:migrate` applied the five pending migrations, phase 5's three
and these two, in order: `5 migration(s) applied.` The listings were intact afterwards
and the three inventory constraints present.

Correctness that matters lives in the database:

- **`inventory_allocations`** is the consumption record (RATE-020). Its trigger takes one
  of every night from `availability_days` with ADR-0002's conditional decrement, or
  refuses the row (`23P01`, `inventory_allocations_within_availability`). Releasing gives
  every night back. Moving a stay takes the new nights before giving back the old, in
  one statement (BOOK-030). A released allocation is never revived (BOOK-013).
- **`inventory_allocations_no_overlap`**: a single unit's live allocations, held or
  booked, never overlap.
- **`bookings_no_overlap_excl`**: a single unit is never confirmed to two overlapping
  stays (ADR-0002).
- **`availability_days_count_within_capacity`**: never below zero or above capacity.
- **`pmtp_bookings_guard`**: the state machine (BOOK-024), exactly one version per change
  (BOOK-025), and the parties, unit and currency never change.
  `booking_events_one_per_version` means two writers of one version cannot both land.
- **`pmtp_stay_holds_guard`**: an ended hold is never revived or extended (BOOK-013).
- **`stay_quotes_immutable`**, **`cancellation_policies_immutable`**: a price and a
  policy's wording stay as given (RATE-031, BOOK-007).
- **`bookings_confirmed_is_paid`**: confirmed, in stay, completed or no-show only with a
  verified payment (INV-B).
- **`payment_events_once`**, **`refunds_one_per_event`**: a repeated delivery or retry
  has one effect.

`availability_days`, `rate_plans`, `cancellation_policies` and `bookings` carry an
organization and are in the tenant-scoping lint list and its proof
(`tenant-scoping-tables.spec.ts`).

**Contracts** (`packages/contracts/src/stays.ts`, new), purely additive: 33 operations and
54 schemas added to the OpenAPI document, none removed or changed. New error code
`AMENDMENT_REQUIRES_PAYMENT`; new audit actions for policy versions, plan, calendar and
tax changes, a rejected client price (`stay.price_rejected`) and reconciliation.

**Configuration.** `BOOKING_HORIZON_DAYS` (default 730, at most 1095) and
`BOOKING_HOLD_LIMIT` (default 3, at most 20). `FEATURE_PAYMENTS` still defaults to
`false`; `.env.example` and the tests turn it on, against the sandbox adapter only.
Production refuses the sandbox adapter with payments on, and now also refuses a
placeholder `PAYMENT_WEBHOOK_SECRET`.

## INV-A: inventory is never double-sold

All in `apps/api/test/integration/stay-inventory.spec.ts`, against PostgreSQL.

| Item   | Demonstration                                                                            | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| INV-A1 | Concurrent hold requests for the last available unit produce exactly one success         | Eight guests race the whole hold path: one wins, seven refused `UNIT_UNAVAILABLE` (`409`). A stay overlapping by one night is refused; a departure and an arrival share a date. Twelve raw transactions at a barrier: one lands, eleven refused by the counted decrement. With the counts made wrong on purpose, twelve at a barrier: one lands, eleven refused by `inventory_allocations_no_overlap` alone. Forced interleavings: refused at the first writer's commit, accepted after its rollback, by each layer alone |
| INV-A2 | A high-concurrency confirmation loop never produces two overlapping confirmed bookings   | Five rounds of six guests racing quote, hold, book and pay over the same nights, each payment delivered twice at once; after every round, no overlapping confirmed stays. Two raw confirmations at a barrier with the allocation layer removed: refused by `bookings_no_overlap_excl` alone. Forced interleaving on confirmations: refused at the other's commit; accepted after its rollback, and the other then never confirmable                                                                                       |
| INV-A3 | A pooled unit of capacity _n_ never allocates more than _n_ on any date under load       | Twelve guests race for a pool of 3: exactly 3 win. Staggered, overlapping load through confirmation and cancellation: never more than 3 on any date. Thirty raw transactions at a barrier: exactly 3 land. A write below zero or above capacity refused by `availability_days_count_within_capacity`                                                                                                                                                                                                                      |
| INV-A4 | An expired hold releases its allocation, and a late payment does not revive it           | The reaper releases at expiry; the payment after lands in reconciliation. With nothing having ended the hold, the late payment ends it itself and confirms nothing                                                                                                                                                                                                                                                                                                                                                        |
| INV-A5 | A reaper outage cannot let an expired hold block inventory                               | With no reaper run (`job_runs` empty): the next guest gets a lapsed hold's nights; of six racing for them, exactly one                                                                                                                                                                                                                                                                                                                                                                                                    |
| INV-A6 | An amendment acquires new dates before releasing old ones, and fails with no side effect | A stay moved by a night never gives up the nights it keeps. With one new night gone the amendment fails, and the booking, every allocation, every count, the events and the refunds are exactly as before. An amendment racing holds for the night it gives up and the night it wants: exactly one of it and the competing hold wins, and booking and allocation agree                                                                                                                                                    |
| INV-A7 | An inbound external channel booking passes through the same serialization                | `ChannelInventoryEntry`, the internal entry point the channel adapter will use: a channel and five direct guests race for the last nights, exactly one wins. The same channel reference delivered again takes nothing more (`inventory_allocations_one_per_channel_booking`) and blocks the nights to guests                                                                                                                                                                                                              |

After every race the tests also check, in SQL, that no two live allocations or confirmed
bookings of the unit overlap, and that each date's count equals its capacity less what
the allocations claim (RATE-020).

**Deadlocks.** Two writers that change different rows at the same instant can each find
the other's uncommitted entry in an exclusion check and wait on each other. PostgreSQL
aborts one (`40P01`). Nothing is double-sold. Production retries it
(`runSerializableWithRetry`, `runWithConflictRetry`), and the retry is then refused by
the constraint. The raw barrier test for two confirmations retries the same way and
still demands exactly one confirmation and that constraint.

This was found by soaking, not by design. Before the retry existed, the barrier test for
two confirmations failed in 2 of 3 runs with
`expected ['40P01:undefined'] to deeply equal ['23P01:bookings_no_overlap_excl']`: the
deadlock detector had aborted one confirmation, and nothing had been double-sold. With
the retry, the then 21-test suite passed 5 of 5 runs. The assertion was not loosened: it
still demands exactly one success and the named constraint.

### Recorded output

`stay-inventory.spec.ts` run five times in a row, on one machine also building and
running the unit suite, so under contention:

```
run 1:  Tests 26 passed (26)    Duration  69.09s
run 2:  Tests 26 passed (26)    Duration  79.73s
run 3:  Tests 26 passed (26)    Duration 215.79s
run 4:  Tests 26 passed (26)    Duration 133.67s
run 5:  Tests 26 passed (26)    Duration  76.33s
```

The forced interleavings, alone:

```
✓ INV-A1, INV-A2: the interleaving an application check loses (5)
  ✓ by the counted decrement: the second writer, checked and found clear, is refused at the first one’s commit
  ✓ by the counted decrement: the same second writer is accepted when the first rolls back
  ✓ by inventory_allocations_no_overlap alone, with the counts made wrong on purpose
  ✓ by bookings_no_overlap_excl alone: a confirmation checked and found clear is refused at the other’s commit
  ✓ by bookings_no_overlap_excl alone: the same confirmation is accepted when the other rolls back, and the other can then never be confirmed
```

The same five with the three database guards dropped (the mutation run):

```
× by the counted decrement: the second writer, checked and found clear, is refused at the first one’s commit
  Error: backend 87763 never waited on the first writer
× … (all five, the same error)
Tests  5 failed | 21 skipped (26)
```

## INV-B1 and INV-B5

| Item   | Demonstration                                                       | Tests                                                                                                                                                                                                                                      |
| ------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| INV-B1 | A client-supplied amount differing from the server total is refused | `stay-inventory.spec.ts`: refused `PRICE_MISMATCH`, no booking written, the attempt in the audit log with both amounts; the hold still holds and books at the server's total. `stays-journey.e2e-spec.ts`: the same over HTTP (`409`)      |
| INV-B5 | A payment after hold expiry creates no booking                      | `stay-inventory.spec.ts`: a verified payment for an expired hold confirms nothing, pays nothing, takes no nights and lands in reconciliation with its payment event; INV-A4 proves both orders (reaper first, payment first). Sandbox only |

## Closed from phase 5

- **LEAD-001.** `bookings.spec.ts` "takes no enquiry on a short stay: it is booked, never
  enquired about (LEAD-001)". A short stay can now be published, so the refusal coded
  in phase 5 runs.
- **PROP-037.** `BookingAddressRelease` registers the confirmed-booking ground.
  `bookings.spec.ts` "gives the guest the precise address once the stay is confirmed,
  and not before or after cancelling (PROP-037)". Each release is logged in
  `listing_address_releases`.

## Decisions a human might have made differently

Recorded so they can be found and reversed. None is irreversible; each is a reading of
the prompt where it was silent.

- **Money.** A restriction failing at confirmation, and a payment after a hold ended, go
  to reconciliation with no automatic refund. A duplicate webhook delivery answers `200`
  with `duplicate: true`.
- **Confirmation checks the hold and the restrictions, not the listing's publication.**
  So a stay already paid for still confirms after the listing's organization is
  suspended or its mandate revoked, and a confirmed stay survives both
  (`bookings.spec.ts`, the INV-D4 and ORG-023 tests).
- **Changes to a stay.** Recording arrival, departure or no-show answers `201` and takes
  no `Idempotency-Key`: it has no money or inventory effect. A no-show keeps its nights.
  An amendment is refused on or after the arrival date. A guest's cancellation follows
  the captured tiers; a host's or the platform's refunds in full.
- **Limits.** The reaper runs every 15 seconds. One rate plan must price every night of a
  stay; a stay two plans would share is refused, not mixed. Three holds per guest.
- **Access.** A booking someone may not see answers `404`; retiring a tax rule as anyone
  but finance staff answers an open `403`.
- **INV-B2 is not proven.** A refused webhook signature is logged and refused, and raises
  no event. Phase 7.

## Reconstructed requirement text (†)

`SRS-PMTP-001` is not in this repository, and the phase 6 prompt states only some of
these requirements. The text of the following rows is reconstructed from the prompt,
ADR-0002 and what the code was built to do. Each needs product-owner confirmation; until
then it traces to nothing checkable.

- RATE: RATE-002, RATE-003, RATE-006, RATE-008, RATE-010, RATE-012, RATE-014, RATE-015,
  RATE-023, RATE-025, RATE-026, RATE-027, RATE-028, RATE-029, RATE-032, RATE-034.
- BOOK: BOOK-001, BOOK-002, BOOK-004, BOOK-006, BOOK-008, BOOK-010, BOOK-011, BOOK-015,
  BOOK-023, BOOK-024, BOOK-026, BOOK-027, BOOK-028, BOOK-029, BOOK-031, BOOK-032,
  BOOK-033, BOOK-037, BOOK-038, BOOK-039, BOOK-040, BOOK-042.

ADR-0002 lists BOOK-010, BOOK-011 and BOOK-026 as its requirements without their text.
The reconstructions read them as a quote held once, a guest releasing their own hold,
and who may see a booking. If the SRS gives them as the non-overlap mechanisms
themselves, the INV-A evidence above is their proof.

## Verification

Every step of `pnpm verify`, run on this branch on 3 December 2026 against local
PostgreSQL and Redis:

```
format      0    lint        0    typecheck   0    build       0
unit        Test Files  54 passed (54)     Tests  1731 passed (1731)
integration Test Files  35 passed (35)     Tests   742 passed (742)    783.37s
e2e         Test Files  25 passed (25)     Tests   285 passed (285)    151.61s
realtime    Test Files   2 passed (2)      Tests     6 passed (6)       21.23s
```

The format check ran with `docs/testing/` excluded: that folder is another piece of work,
untracked and not part of this change, so CI's clean checkout does not contain it.
CI's own run on the pull request is the check that counts.
