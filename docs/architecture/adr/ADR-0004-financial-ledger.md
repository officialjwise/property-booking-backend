# ADR-0004: Double-entry ledger as the only financial record

- **Status:** Accepted
- **Date:** 2026-12-02
- **Requirements:** PAY-024 to PAY-031, PAY-056, INV-B

## Context

The platform takes money for short stays, keeps a commission, and pays hosts and
agencies. It must be able to answer, for any booking and any date: what was charged, what
settled, what was refunded, what commission accrued, what was paid out, and why each
figure is what it is.

The tempting shortcut is a `payments` table with a `status` column, updated as things
progress, with revenue derived by summing bookings. It works until the first partial
refund, the first chargeback, the first provider fee, or the first time a settlement
report disagrees with the application. At that point there is no way to reconstruct what
was true last Tuesday.

## Options

**Mutable payment rows.** Fast to write, and it destroys history on every update. A
dispute six months later cannot be answered.

**An event log without accounts.** Preserves history, but every balance becomes a fold
over the whole log, and there is no structural check that the books balance.

**Double-entry accounts with immutable postings.** The accounting profession's answer to
exactly this problem, several centuries old and not improved upon.

## Decision

Every movement of money is an immutable posting against double-entry accounts.

**Accounts** distinguish at minimum: provider clearing, platform revenue, tax collected,
supplier liability, guest prepayment liability, refunds payable, chargebacks and write-offs.

**Postings are immutable.** No `UPDATE`, no `DELETE`. A correction is a new compensating
posting referencing the entry it corrects, with a reason. The audit trail is the table
itself.

**Every posting balances.** Debits equal credits within a single currency, checked at
write time. A posting never crosses currencies: a conversion is two postings through a
conversion account, recording the rate and its timestamp.

**Every posting is idempotent.** A unique constraint on the originating event means a
duplicate webhook or a retried job produces exactly one posting.

**Money is an integer in minor units with an ISO 4217 code.** Never a float. Currencies
without a minor unit, and those with three decimal places, come from a metadata table
rather than an assumption of two.

**Every monetary figure anywhere is derived from the ledger.** Receipts, statements,
dashboards, dispute evidence and reports. Never from booking rows, because booking rows
do not know about a partial refund that failed and was retried.

**Reconciliation** runs on a schedule against the provider's settlement report, recording
every match, mismatch, missing and unexpected item. It is re-runnable with no side
effects and produces the same result for the same inputs. A trial balance job raises an
alert on any imbalance.

**Disbursement is separated.** A payout is created by one person and approved by another,
never the same one, with step-up authentication, and is withheld where a dispute,
unresolved reconciliation item or suspension exists.

## Consequences

**Good.** Any figure can be explained and reproduced at any later date. A duplicate
provider event is structurally harmless. An imbalance is detected by a job rather than by
a customer. The model is familiar to any accountant or auditor who reviews it.

**Bad.** More rows and more code than a status column: a single booking produces several
postings. Developers unfamiliar with double-entry need the account structure explained,
which is why it is documented rather than inferred. Reporting queries aggregate postings
rather than reading a cached total, so the common aggregates need indexes and, later,
materialised views.

**Boundary.** The platform is a merchant of record for its own bookings and a commission
earner. It does not hold client money in escrow, does not lend, and is not a financial
institution. Nothing in the product describes a balance in terms that imply otherwise.

**Evidence required.** INV-B1 through INV-B10.
