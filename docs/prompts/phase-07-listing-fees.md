# Phase 7: Listing fees, free reservations and the ledger

> Paste into Claude Code at the repository root. Phase 6 must be complete with all seven
> INV-A items green. Read ADR-0010, then ADR-0004.
>
> This prompt replaces [`phase-07-payments-and-ledger.md`](phase-07-payments-and-ledger.md),
> which was written for a business that charges guests for stays. Slices 1 to 4b and 5a
> of that prompt are merged and stay. What they built that only a guest payment needs is
> switched off in slice 2 below, not deleted (ADR-0010).

## Context

The platform earns from supply, not from stays.

- **Owners and agencies pay a listing fee:** one month in advance per listing, at a rate
  platform administrators set.
- **A guest's reservation is free.** The guest and the owner or agency settle payment
  between them, off the platform.

This phase carries INV-B for that money:

- **Server-computed:** every fee is computed by the server.
- **Provider-verified:** it is collected through the provider port and confirmed only by
  a verified event.
- **Immutable:** it is recorded in the ledger and reconcilable to the provider's own
  records.

The boundary from the original prompt stands. The platform holds no client money, takes
no deposits, lends nothing and is not a financial institution. Nothing built here may
imply otherwise.

`FEATURE_PAYMENTS` stays off in production, and the sandbox stays the default, until an
executed merchant agreement and a passing provider certification exist. That is
`[GATE-PSP]`, and it is not an engineering decision.

## Already built (phase 7 slices 1 to 4b, 5a)

All of this carries over to listing fees unchanged:

- payment boundaries;
- the payment port and the deterministic sandbox;
- signed webhooks verified over the raw body;
- the verbatim inbox;
- idempotent processing;
- the poll for missed deliveries;
- the double-entry ledger with its trial balance and alerts;
- reversal and conversion by finance.

Guest-only parts, to be switched off in slice 2:

- payment intents for bookings;
- confirmation by payment;
- commission accrual;
- guest refunds;
- the `refundPending` booking figures;
- payout details.

Slice 5b (payouts) was built on a branch and is not to be merged.

## Requirements to satisfy

These were reconciled against ADR-0010:

- **Still required:** PAY-002, PAY-003, PAY-006, PAY-008 to PAY-011, PAY-014 to PAY-018,
  PAY-020 to PAY-031, PAY-050 to PAY-056. They now apply to fee payments.
- **New, `[DERIVED]` from ADR-0010:** FEE-001 to FEE-016, and BOOK-043 to BOOK-046.
- **MSG-012 to MSG-020:** read as fee receipts and reservation notifications.
- **Withdrawn:** the guest-money requirements, listed with their reason in the
  traceability matrix.

## Build, one slice per pull request

### 1. The decision, recorded (documents only)

ADR-0010, this prompt, the matrix reconciled, the invariants reworded where they
described guest money. No code.

### 2. Free reservations, confirmed by the listing organization

- A booking created from a hold charges nothing and is **requested**. Its nights stay
  claimed under INV-A's serialisation (BOOK-043).
- The organization that listed the stay accepts or declines it, through members who may
  record a stay (BOOK-027). Each decision is audited and versioned like every booking
  transition (BOOK-044).
- Unanswered after **24 hours** (configurable), it expires and its nights are released by
  the same belt-and-braces expiry holds use (BOOK-045).
- The guest is told of each outcome through the outbox (BOOK-046).
- The cancellation policy is still captured and shown. The platform computes no refund
  and records none.
- Guest payment moves behind `FEATURE_GUEST_PAYMENTS`. It is off in every environment,
  and production refuses it at boot. The specs that prove the dormant path turn it on
  for themselves alone. The payout details endpoints answer `FEATURE_DISABLED` while it
  is off.
- A hand-written migration adds the new booking states. Existing bookings keep theirs.

### 3. The fee schedule

- Platform administrators, in person and freshly re-authenticated, set one monthly fee
  per listing intent (sale, long-term rent, short stay) per currency. Each change takes
  effect from a date and never rewrites an earlier fee (FEE-001, FEE-002).
- Anyone may read the fees in force; organizations need them before they list (FEE-003).
- A fee change applies from the next invoice only, never to a period already invoiced,
  whether it is a decrease or an increase (FEE-016, INV-B11). Prove both directions
  against an invoice already issued.
- Each fee records its tax treatment, which is `none` (FEE-014). No tax is charged, but
  the treatment is a stored fact, not an assumption.

### 4. Fee invoices, payment and receipts

- An organization issues an invoice for a listing's next period. The amount and currency
  come from the schedule in force at issue, stored on the invoice, never from the client
  (FEE-004, INV-B1). The request needs an `Idempotency-Key`, and a repeat returns the
  same invoice (FEE-005).
- It is paid through the payment port. **Only a verified provider event marks it paid,
  applied once** (FEE-006, INV-B2 to INV-B4).
- Payment posts `listing_fee_paid` (debit provider clearing, credit platform revenue) in
  the same transaction that records it (FEE-007, PAY-028).
- One paid invoice grants exactly one period, however often or concurrently its event
  arrives (FEE-008).
- A receipt is reproducible from the invoice's stored snapshot and the ledger alone
  (FEE-009, INV-B10).
- The invoice keeps the fee amount and the tax amount apart (FEE-014):
  - It stores the fee, the tax and their total as separate figures, with a check
    constraint that the total is the fee plus the tax.
  - The tax is zero, and it is written as zero rather than left empty.
  - The receipt renders no tax line while the tax is zero.
  - A future tax is a new treatment and a new line. It never needs a migration that
    reinterprets an issued invoice.
  - Prove that an invoice and its receipt carry no tax line and charge exactly the
    fee.
- An unmatched or mismatched fee payment goes to reconciliation, never discarded
  (PAY-020).
- Nothing in an interface or a document describes the platform as holding money for
  anyone: it collects listing fees and nothing else (FEE-013, which replaces PAY-001).

### 5. The publish gate and lapse

- Publication requires a paid period covering the present. It joins the publish gate's
  list of unmet conditions; it does not replace the gate (FEE-010, INV-D1).
- A scheduled job withdraws a listing whose paid period has ended unpaid, through the
  same withdrawal path as any lost condition (FEE-011). Renewal pays the next period
  before the current one ends, and the listing is never off the public surface in
  between (FEE-012).
- A listing withdrawn mid-period by moderation or a lost mandate (FEE-015):
  - stops being published at once;
  - gets no fee back, and the platform posts no reversal;
  - does not have its current period extended;
  - cannot be invoiced for the next period while it stays withdrawn.

  This does not apply to a listing withdrawn because its period lapsed unpaid. That
  listing must still be invoiceable, or it could never return.

### 6. Reconciliation, disputes and notifications

- A reconciliation run compares fee payments with the provider's settlement report,
  recording each match, mismatch, missing and unexpected item (PAY-050). It is
  re-runnable with no side effects (PAY-051), and unreconciled items age in a finance
  queue (PAY-052).
- A chargeback on a fee payment is worked to an outcome with evidence from the stored
  snapshots and the ledger (PAY-053, PAY-054). Whether it also withdraws the listing is
  for the product owner. Ask; do not decide.
- Receipts and reminders through the outbox: the invoice issued, paid, expiring and
  lapsed (MSG-012 to MSG-020, reread for fees).
- The zero-sum run (INV-B6): sum the ledger after mixed fee payments, a reversal, a
  conversion and a dispute, and assert exactly zero.

## Tests

- **Unit:** fee lookup by intent, currency and date; period arithmetic in the property's
  zone, never the server's; the reservation answer deadline.
- **Integration, where this phase is proven:**
  - concurrent requests for the same nights;
  - an unanswered reservation expiring and releasing its nights;
  - a duplicate, forged, out-of-order and unmatched fee payment;
  - concurrent deliveries granting one period;
  - a listing refused publication without a paid period and withdrawn when it lapses;
  - a reconciliation run twice with an identical result.
- **End-to-end:** an agency is invoiced, pays in the sandbox, publishes; a guest reserves
  for free; the agency accepts; the period lapses and the listing comes down.

## Evidence to record

Rows marked `withdrawn` keep their tests as evidence of the dormant path, and are not
counted.

- **INV-B1 to INV-B4 and INV-B6:** again for fee payments.
- **INV-B10:** fee receipts.
- **INV-B11:** a fee is never client-determined.
- **INV-B12:** one paid invoice grants one period.
- **INV-D8:** a listing is visible only while a paid period covers the present.

## Questions for the product owner

The product owner settled all four on 2026-12-11. ADR-0010 records each answer and its
reasoning under "Settled after acceptance".

- **Tax on fees: decided 2026-12-11.** None is charged, and the fee and its tax stay
  separate figures (FEE-014). This is no longer a default; see ADR-0010.
- **A listing withdrawn mid-period: decided 2026-12-11.** It gets no fee back, its period
  is not extended, and it is not invoiced while it stays withdrawn (FEE-015).
- **A fee change: decided 2026-12-11.** It applies from the next invoice only, up or
  down (FEE-016).
- **Phase 8 subscriptions: decided 2026-12-11.** They stay orthogonal to listing fees. A
  subscription buys capability, never listing count. There is no quota, no allowance and
  no overage, and a tier never changes what a listing costs or whether it is invoiced.

## Do not

- Do not enable `FEATURE_PAYMENTS` with a real provider before `[GATE-PSP]` closes.
- Do not enable `FEATURE_GUEST_PAYMENTS` anywhere outside its own specs.
- Do not update a ledger row, ever. Compensate.
- Do not mark a fee paid from a redirect, a client callback or an operator's button.
- Do not take a fee amount from the client.
- Do not merge `feat/payouts-approval-execution`.

## Done when

- `pnpm verify` passes.
- Every phase 7 row reads `verified` or `withdrawn` with its reason.
- The evidence listed above is green, with recorded output.
- The trial balance job runs clean.
- OpenAPI and Postman are regenerated and committed.
