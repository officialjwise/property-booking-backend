# Phase 7: Payments, ledger, refunds and reconciliation

> **Superseded on 2026-12-10 by [`phase-07-listing-fees.md`](phase-07-listing-fees.md)
> and [ADR-0010](../architecture/adr/ADR-0010-free-reservations-and-listing-fees.md).**
> This prompt assumed guests pay the platform for stays. They do not: reservations are
> free, and revenue is a listing fee paid by owners and agencies. It is kept as the record
> of what slices 1 to 4b and 5a were built against. Do not build from it.

> Paste into Claude Code at the repository root. Phase 6 must be complete with all seven
> INV-A items green. Read ADR-0004 before writing section 2.

## Context

This phase carries INV-B. The requirement is simple to state and demanding to build:
**every movement of money is initiated by the server, verified cryptographically,
recorded immutably, and reconcilable to the provider's own records.**

The boundary matters as much as the mechanism. The platform is a merchant of record for
its own bookings and a commission earner. It does not hold client money in escrow, does
not lend, and is not a financial institution. Nothing built here may imply otherwise.

`FEATURE_PAYMENTS` stays off, and the sandbox adapter stays the default, until an
executed merchant agreement and a passing provider certification exist. That is
`[GATE-PSP]` and it is not an engineering decision.

## Requirements to satisfy

**PAY-001 to PAY-056** in full. Also **BOOK-019, BOOK-039, BOOK-041, BOOK-042** (the
booking side of confirmation and refunds) and **MSG-012 to MSG-020** (receipts and
notifications through the outbox).

## Build

### 1. Boundaries first

These constrain everything after them, so implement the refusals before the features.

- No escrow, no custody of client funds, no deposit-taking. Nothing in any interface or
  document describes the platform as a bank, an escrow agent or a licensed financial
  institution (PAY-001).
- **Full card numbers, CVVs and track data are never received, processed, logged or
  stored.** Card entry happens in provider-hosted fields or a provider SDK (PAY-002).
  Add a test that asserts no card-shaped field exists on any DTO.
- Payment collection is not enabled in any environment before `[GATE-PSP]` closes
  (PAY-003).

### 2. The ledger

Build this **before** the provider integration. The ledger is the record; the provider is
a source of events for it.

- Double-entry accounts, at minimum: provider clearing, platform revenue, tax collected,
  supplier liability, guest prepayment liability, refunds payable, chargebacks,
  write-offs (PAY-027).
- **Postings are immutable.** No `UPDATE`, no `DELETE`, enforced by the same
  append-only trigger pattern the audit table uses (PAY-024).
- **Every posting balances**, debits equal credits within one currency, checked at write
  time (PAY-025). A posting never crosses currencies: a conversion is two postings
  through a conversion account recording the rate and its timestamp (PAY-029).
- A correction is a new compensating posting referencing what it corrects, with a reason
  (PAY-026).
- Every posting carries its originating event and an idempotency key, with a unique
  constraint making a duplicate posting impossible (PAY-028).
- A trial balance is producible for any date, checked by a scheduled job that alerts on
  any imbalance (PAY-031).
- **Every monetary figure shown anywhere is derived from the ledger**, never from
  booking rows (PAY-056). Booking rows do not know about a partial refund that failed
  and was retried.

### 3. Payment intents and the provider port

- Amount and currency come from a **stored price snapshot**, never from a client
  (PAY-006).
- `Idempotency-Key` required; a repeat returns the existing intent (PAY-008).
- All provider interaction behind a provider-agnostic port. **No provider type, field
  name or error code in domain logic** (PAY-009).
- The deterministic sandbox adapter already in the configuration must simulate success,
  decline, timeout, duplicate, out-of-order and forged events, with no network access
  (PAY-010). Extend it as needed; the suite must never require a credential.
- The configured provider and its mode are visible to administrators, and a
  non-production mode is **unmistakable** in the back office (PAY-011).
- Intent expiry does not by itself cancel the booking: it releases the hold under the
  Phase 6 rules and leaves the intent in a terminal, auditable state (PAY-013).

### 4. Webhooks

The adversarial surface. Build it defensively.

- **Verify the provider's signature over the raw request body before any parsing or
  business logic** (PAY-014). This means capturing the raw body for the webhook route
  specifically; a parsed-and-re-serialised body will not verify.
- An invalid, absent or expired signature changes no state and raises a security event
  (PAY-015).
- **Persist every received event verbatim**, with signature metadata and receipt
  timestamp, before processing (PAY-016).
- Processing is idempotent on the provider's event identifier, enforced by a unique
  constraint (PAY-017).
- Tolerate out-of-order arrival using the provider's own ordering or state data; **an
  older event never overwrites newer known state** (PAY-018).
- **A successful payment for an expired or released hold does not create a booking.** It
  is recorded, routed to reconciliation, the guest is informed, and a finance operator
  resolves it by rebooking or refund (PAY-019). This is INV-A4 and INV-B5 meeting.
- An unmatched event is stored and routed to reconciliation, never discarded (PAY-020).
- Acknowledge within the provider's timeout by persisting, with business processing
  asynchronous through the outbox (PAY-021).
- **Poll or reconcile on a schedule as well**, so a missed webhook cannot leave a payment
  unrecorded indefinitely (PAY-022).

### 5. Refunds, commissions, payouts

- A refund is only against a verified settled payment, never exceeds the net captured,
  and is idempotent on the cancellation that caused it (PAY-032, PAY-033).
- A pending refund is visibly distinguished from a settled one everywhere (PAY-034).
- A failed refund retries with backoff, alerts finance after a threshold, and never
  silently drops (PAY-035).
- Commission accrues against **the agreement version in force at the transaction
  timestamp**, idempotently, and reverses only by compensating posting (PAY-038, PAY-039).
- **A payout requires two distinct approvers, and the creator is never an approver**
  (PAY-044), with step-up authentication and an audit record (PAY-045).
- Payouts are withheld on an open dispute, unresolved reconciliation item, pending
  moderation action, suspended organization or failed verification (PAY-046).
- Beneficiary changes suspend payouts until re-verification and notify out of band
  (PAY-049).

### 6. Reconciliation and disputes

- A reconciliation run compares platform records against the provider's settlement
  report, recording every match, mismatch, missing and unexpected item (PAY-050).
- **Re-runnable with no side effects, producing the same result for the same inputs**
  (PAY-051).
- Unreconciled items age in a finance queue and alert past a threshold (PAY-052).
- A chargeback freezes the related payout and is worked to an outcome with evidence
  assembled from stored snapshots, ledger entries, messages and booking events (PAY-053,
  PAY-054).

## Tests

**Unit**: ledger posting balance validation; commission calculation and reversal against
agreement versions; cancellation refund amount; signature verification against known
vectors.

**Integration**, where this phase is proven:

- Valid, duplicate, forged, out-of-order and unmatched webhooks.
- Payment after hold expiry: no booking, lands in reconciliation.
- Concurrent refund retries: exactly one refund.
- Trial balance reconciles after a sequence of charges, refunds and commissions.
- Payout self-approval refused; execution retried without double disbursement.
- Reconciliation run twice: identical result, no side effects.

**End-to-end**: quote, hold, pay in sandbox, confirm, receipt, cancel, refund, statement;
a tampered total rejected; a booking confirmed only by a verified event.

## Evidence to record

**All ten INV-B items.** INV-B10 in particular: a receipt for any past booking is
reproducible from stored snapshots and ledger entries alone, with no recomputation. Prove
it by generating a receipt, changing the rate plan and the policy, and generating it
again identically.

## Do not

- Do not enable `FEATURE_PAYMENTS` or a real provider before `[GATE-PSP]` closes.
- Do not update a ledger row, ever. Compensate.
- Do not confirm a booking from a redirect, a client callback or an operator's button.
- Do not derive a revenue figure from booking rows.
- Do not parse a webhook body before verifying its signature.
- Do not implement escrow, a stored balance, or anything that reads as custody.
- Do not store a full card number anywhere, including a log, a test fixture or a comment.

## Done when

`pnpm verify` passes, PAY rows read `verified`, all ten INV-B items are green with
recorded output, the trial balance job runs clean, OpenAPI and Postman regenerated and
committed.
