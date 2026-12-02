# Phase 6: Rate plans, availability, holds and bookings

> Paste into Claude Code at the repository root. Phase 3 must be complete. Read ADR-0002
> before writing anything in section 3.

## Context

This phase carries INV-A, the invariant whose failure cannot be apologised away: two
guests confirmed into one unit, one of them arriving at night in a different country.

The booking path is quote, hold, pay, confirm, and each step has a **different**
guarantee:

| Step    | Guarantees                                     |
| ------- | ---------------------------------------------- |
| Quote   | A price, for a window. Nothing else            |
| Hold    | Inventory, for a short window. Nothing else    |
| Confirm | The stay, and only on a verified payment event |

Most of the requirements exist to stop those guarantees leaking into one another.

## Requirements to satisfy

**RATE-001 to RATE-034** and **BOOK-001 to BOOK-042** in full. Payment confirmation
arrives in Phase 7; until then confirmation runs against the deterministic sandbox
adapter.

## Build

### 1. Rate plans and pricing (`src/modules/rates`)

- A rate plan belongs to a unit or pool with name, currency, base nightly amount **in
  minor units**, occupancy basis, cancellation policy reference and active range
  (RATE-001).
- Date-range overrides for seasons, weekends and specific dates, with **a documented,
  deterministic precedence order** from most specific to least (RATE-004, RATE-005).
  Expose an internal endpoint that explains how a given night resolved; you will need it.
- Changing a rate plan never alters an existing quote within its window, a hold, or a
  confirmed booking (RATE-007).
- Charges modelled explicitly with type, basis and amount (RATE-009, RATE-010). Taxes
  configurable per jurisdiction, recorded as inclusive or additive, itemised separately
  from host fees (RATE-011).
- **All arithmetic in integer minor units**, one documented rounding point, and the sum
  of itemised lines always equals the stated total (RATE-013). Use the contracts helpers.

### 2. Availability and inventory

- Availability per unit or pool **per local calendar date**, with an integer available
  count (RATE-016).
- A check constraint keeps the count between zero and capacity, always (RATE-017).
- Blocks are indistinguishable from unavailability to the public (RATE-018).
- Bulk open and close across a range is atomic (RATE-019).
- **Allocation rows are the authoritative consumption record**, not a derived count
  (RATE-020).
- A quote may use cached availability; **a hold re-checks against the database under
  serialization** (RATE-021). Redis is never the source of truth (RATE-022).
- **A date beyond the maintained horizon defaults to unavailable, not available**
  (RATE-024). A gap in maintenance must not sell inventory the host never offered.
- Restrictions per RATE-026 to RATE-028, re-evaluated at hold creation **and again at
  confirmation**, never only at search time (RATE-030).

### 3. Holds and the non-overlap guarantee

This is the heart of the phase. ADR-0002 specifies the mechanism.

**Single units** use an exclusion constraint with `btree_gist`:

```sql
ALTER TABLE bookings ADD CONSTRAINT bookings_no_overlap_excl
  EXCLUDE USING gist (
    unit_id WITH =,
    daterange(arrival_date, departure_date, '[)') WITH &&
  ) WHERE (status IN ('confirmed', 'in_stay'));
```

The half-open range means a departure on the 10th does not collide with an arrival on the
10th. The partial `WHERE` means a cancelled booking stops blocking.

**Pooled units** use an atomic conditional decrement:

```sql
UPDATE availability_days
   SET available_count = available_count - 1
 WHERE unit_id = $1 AND date = $2 AND available_count > 0;
```

Zero rows affected means sold out.

Then:

- Hold creation re-verifies availability, restrictions and price validity **inside the
  same transaction that records the allocation** (BOOK-009).
- Configurable time to live, default 15 minutes, remaining time returned to the client
  (BOOK-016).
- **Expiry is belt and braces**: a scheduled reaper releases expired holds, _and_ the
  allocation check at the next competing request treats a lapsed hold as released
  (BOOK-012). A stalled worker must not block inventory.
- **An expired hold is never revived. A payment arriving after expiry does not resurrect
  it** (BOOK-013). It goes to reconciliation.
- A guest holds at most a configurable number of concurrent holds, so inventory cannot be
  denied by hold flooding (BOOK-014).

Use `runSerializableWithRetry` where correctness needs it; it already handles `40001` and
`40P01` with jittered backoff.

### 4. Quotes and price snapshots

- Server-side only. **A client never computes or submits a total**, and a client-supplied
  amount that differs from the server total is rejected and logged (BOOK-005).
- Explicit expiry; an expired quote cannot become a hold or a booking (BOOK-003).
- **An immutable price snapshot** capturing every resolved nightly amount, charge line,
  tax line, currency, rate plan version and policy version (RATE-031).
- The cancellation policy is captured **in full text and by version**, not by reference to
  a mutable record (BOOK-007).
- Any receipt, invoice, statement or dispute response is reproducible from the snapshot
  alone (RATE-033).

### 5. Bookings, amendments, cancellation

- **`Idempotency-Key` required on creation.** The facility already exists; apply
  `@Idempotent()` (BOOK-017). Same key with a different payload is a conflict, not a
  silent accept (BOOK-018).
- Confirmation only on a verified payment event, or an explicitly configured pay-later
  policy recorded on the booking (BOOK-019). **A client callback, redirect or success
  page is never sufficient** (BOOK-020).
- Confirmation converts the hold allocation to a booking allocation in one transaction,
  with no window where the inventory is unclaimed (BOOK-021).
- A human-readable, non-sequential reference, safe to quote on the phone (BOOK-022).
- State machine per BOOK-024, every transition carrying actor, reason, timestamp and an
  optimistic version check; a stale or out-of-order transition is rejected (BOOK-025).
- Amendments acquire the new dates under the same serialization **before** releasing the
  old ones, and fail with no side effect if unavailable (BOOK-030).
- Cancellation evaluates **the policy version captured on the booking**, never the
  organization's current policy (BOOK-034), shows the itemised refundable amount before
  confirming (BOOK-035), and **releases inventory immediately, independently of whether
  the refund has settled** (BOOK-036).
- A booking whose payment state is uncertain goes to reconciliation rather than
  triggering a refund against an unverified payment (BOOK-041).

## Tests

**Unit**: price resolution precedence; restriction evaluation; cancellation policy as a
pure function of dates, timestamp and amounts paid; money arithmetic reconciling to the
total.

**Integration**, and this is where the phase is won or lost:

- Concurrent hold requests for the last unit: exactly one success, one specific retryable
  failure.
- High-concurrency repeated confirmation: never two overlapping confirmed bookings.
- A pool of capacity _n_ never allocates more than _n_ on any date under load.
- Hold expiry releases the allocation; a late payment does not revive it.
- Reaper disabled: an expired hold still does not block the next request.
- Amendment acquires before releasing, and rolls back cleanly on failure.
- Availability beyond the horizon defaults to unavailable.

**End-to-end**: quote, hold, pay in sandbox, confirm, receipt, cancel, policy evaluation,
refund initiation; idempotent replay of booking creation; a tampered client total
rejected.

## Evidence to record

**All seven INV-A items.** INV-A7 (an inbound external channel booking passes through the
same serialization) has no channel yet; write the test against the internal entry point
the channel adapter will use, so Phase 8 cannot bypass it.

Also **INV-B1** (a client-supplied amount is rejected) and **INV-B5** (a payment after
hold expiry creates no booking), both of which are provable against the sandbox adapter.

## Do not

- Do not enforce non-overlap in application code. The constraint is the mechanism.
- Do not use a Redis lock for inventory.
- Do not let a quote or a hold be described as a confirmed booking in any field or
  message.
- Do not implement pay-later. DEC-16 defers it.
- Do not implement security deposits. DEC-17 defers it pending a legal answer on custody.
- Do not write concurrency tests against an in-memory database. It cannot refuse an
  overlapping booking and so proves nothing.

## Done when

`pnpm verify` passes, RATE and BOOK rows read `verified`, all seven INV-A items are green
with recorded output, OpenAPI and Postman regenerated and committed.
