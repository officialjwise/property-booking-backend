# CR-001: free reservations, and revenue from listing fees

Change request against `SRS-PMTP-001` version 1.0 of 2026-11-16.

|                                 |                                                                                             |
| ------------------------------- | ------------------------------------------------------------------------------------------- |
| **Requester**                   | Daniel Amoako Kodua, product owner                                                          |
| **Raised**                      | 2026-12-14                                                                                  |
| **Decision record**             | `docs/architecture/adr/ADR-0010-free-reservations-and-listing-fees.md`, Accepted 2026-12-11 |
| **Approval**                    | Product owner. No gate owner's approval is carried; see _Gates_ below                       |
| **Baseline after this request** | SRS-PMTP-001 version **1.1**                                                                |

> **How to read the baseline.** The PDF at `docs/specs/SRS-PMTP-001.pdf` remains version
> 1.0 and is authoritative for every statement it contains. This change request amends
> it. Where the two disagree, this document wins for the IDs it names and the PDF wins
> for every other ID. The baseline is therefore _PDF 1.0 plus CR-001_, and that is what
> version 1.1 means.

## Why this is being raised late

CHG-005 asks that a requirement discovered during implementation enter the document
before its code merges. That did not happen. ADR-0010 was accepted on 2026-12-11 and
phase 7 was built, merged and released as `v0.6.0` against it, inventing 29 identifiers
the specification does not contain. The reconciliation of 2026-12-14 found this, along
with the fact that the document was still at version 1.0.

This request does not pretend otherwise. It records the change now so that the baseline
and the code agree, and so that a later reconciliation does not rediscover the same
conflict and read 30 withdrawn requirements as unbuilt work.

## The change

The platform takes no payment from guests. A short-stay reservation costs the guest
nothing: it is requested, holds its nights, and is accepted or declined by the listing
organization within 24 hours. Revenue comes instead from a monthly fee that the
organization which lists pays per listing, set by platform administrators and required
for the listing to stay published.

Everything INV-A requires of a reservation is unchanged: a server-computed quote, a
hold, and a serialised claim on the nights. What changes is that no money moves between
a guest and the platform, so no custody, refund, chargeback or payout obligation to a
guest or a supplier arises.

ADR-0010 carries the reasoning and the options rejected. It is not repeated here.

## Impact: new requirements (29)

These identifiers were created by ADR-0010 and are in `main` today. They are listed
here so that they belong to the baseline rather than to an architecture decision record,
and so that a test citing `FEE-007` traces to a requirement.

### Listing fees

| ID      | Requirement                                                                                                                                                                                                               |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FEE-001 | Platform administrators, in person and freshly re-authenticated, set one monthly fee per listing intent, in the platform's billing currency                                                                               |
| FEE-002 | A fee change takes effect from a date and never rewrites an earlier fee                                                                                                                                                   |
| FEE-003 | Anyone may read the fees in force                                                                                                                                                                                         |
| FEE-004 | An invoice's amount and currency come from the schedule in force at issue, stored on the invoice, never from the client                                                                                                   |
| FEE-005 | Issuing an invoice requires an `Idempotency-Key`; a repeat returns the same invoice                                                                                                                                       |
| FEE-006 | Only a verified provider event marks an invoice paid, applied once                                                                                                                                                        |
| FEE-007 | A fee payment posts `listing_fee_paid` to the ledger in the transaction that records it                                                                                                                                   |
| FEE-008 | One paid invoice grants exactly one period, however often or concurrently its event arrives                                                                                                                               |
| FEE-009 | A fee receipt is reproducible from the invoice's stored snapshot and the ledger alone                                                                                                                                     |
| FEE-010 | Publication requires a paid period covering the present, as one more condition of the publish gate                                                                                                                        |
| FEE-011 | A listing whose paid period ends unpaid is withdrawn through the publish gate's withdrawal path                                                                                                                           |
| FEE-012 | Renewal pays the next period before the current one ends, with no gap on the public surface                                                                                                                               |
| FEE-013 | The platform collects listing fees only. It offers no custody, deposit-taking or lending, and no interface implies otherwise (was PAY-001)                                                                                |
| FEE-014 | A fee records its tax treatment (`none`) and an invoice its fee, tax and total apart; no tax is charged and no tax line rendered                                                                                          |
| FEE-015 | A listing withdrawn mid-period by moderation or a lost mandate gets no fee back, no extension, and no invoice while withdrawn                                                                                             |
| FEE-016 | A fee change applies from the next invoice only, never to a period already invoiced, whether a decrease or an increase                                                                                                    |
| FEE-017 | Scheduling a listing fee is refused while fee collection is off                                                                                                                                                           |
| FEE-018 | A fee is scheduled per intent and quoted and invoiced in the platform's configured billing currency; a listing's price currency changes nothing it owes, and no conversion enters an invoice or the ledger                |
| FEE-019 | A charged-back fee payment is reversed, ends the period it bought without editing it, and withdraws the listing through the lapse path; the listing stays invoiceable                                                     |
| FEE-020 | The billing screen can read a listing's fee standing: whether anything is owed, the current period, how long a response window has left, and what awaits payment                                                          |
| FEE-021 | A listing is invoiced for the earliest dates it does not currently cover, from today: a month, or up to the next period already paid, whichever is sooner. The invoice costs the full monthly fee; there is no pro-rating |

### Free reservations and invariants

| ID       | Requirement                                                                                                                                                                                                                                                                                    |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| INV-B11  | A fee comes from the schedule in force at invoicing, never from the client                                                                                                                                                                                                                     |
| INV-B12  | One paid invoice grants exactly one period, under duplicate and concurrent delivery                                                                                                                                                                                                            |
| INV-D8   | A listing is visible only while it is in standing for its listing fee: nothing owed for its intent, a paid period covering the present as far as no chargeback ended it, or, published before the first fee for its intent took effect, that fee's first period (ADR-0010, settled 2026-12-13) |
| BOOK-043 | A booking made from a hold charges nothing and is requested; its nights stay claimed under the same serialisation                                                                                                                                                                              |
| BOOK-044 | The organization that listed the stay accepts or declines a request, through members who may record a stay; each decision is audited and versioned                                                                                                                                             |
| BOOK-045 | A request unanswered after 24 hours, configurable, expires and its nights are released                                                                                                                                                                                                         |
| BOOK-046 | The guest is told of each outcome through the outbox                                                                                                                                                                                                                                           |

## Impact: requirements withdrawn (36)

The statements quoted below are taken from the markdown rendering, which carries the
occasional hyphenation artifact from the PDF's text layer. The PDF governs their exact
wording; what this request changes is their status, not their text.

Per CHG-004 each keeps its identifier and its reason, so that historical commits and
test records stay meaningful. The reason for all of them is the same: the statement
concerns money taken from a guest, or an obligation arising from having taken it, and
under this change the platform never takes it.

The code behind these is switched off behind `FEATURE_GUEST_PAYMENTS`, not deleted, and
its tests still run with the flag on. A later product decision could restore any of
them by a further change request.

| ID       | Requirement                                                                                                                                                                                                                                                       |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BOOK-020 | Client-side callbacks, redirects and success pages shall never be sufficient to confirm a booking                                                                                                                                                                 |
| BOOK-032 | An amendment requiring additional payment shall not take effect until that payment is verified, and the inventory shall be held meanwhile under the standard hold rules                                                                                           |
| BOOK-039 | Refund execution shall be performed through the PAY family and shall be idempotent. A refund shall never be initiated twice for one cancellation                                                                                                                  |
| BOOK-041 | Cancellation of a booking whose payment state is uncertain shall route the booking to reconciliation rather than issuing a refund against an unverified payment                                                                                                   |
| INV-B10  | A receipt for any past booking is reproducible from stored snapshots and ledger entries alone                                                                                                                                                                     |
| INV-B5   | A payment arriving after hold expiry creates no confirmed booking and lands in reconciliation                                                                                                                                                                     |
| INV-B7   | A refund is never issued twice for one cancellation, under concurrent retries                                                                                                                                                                                     |
| INV-B8   | A commission accrual and its reversal are idempotent per transaction                                                                                                                                                                                              |
| INV-B9   | A payout cannot be created and approved by the same person, and cannot execute twice                                                                                                                                                                              |
| LEAD-021 | Where a reservation fee or holding deposit is taken on a sale or long lease, it shall be treated under the PAY family with an explicit refund policy and shall require legal sign-off before the feature is enabled                                               |
| ORG-024  | A commission agreement shall be held between the platform and an organization, versioned, with effective dates, rate basis and applicable transaction types                                                                                                       |
| ORG-025  | A commission agreement shall never be applied retroactively. Accrual shall use the version in force at the transaction timestamp                                                                                                                                  |
| ORG-026  | An organization shall declare payout beneficiary details, which shall require step-up authentication to add or change, shall be verified, and shall enter a cooling-off period before first use                                                                   |
| ORG-028  | Exceeding a listing quota shall block new publication with a clear message and shall not withdraw already-published listings                                                                                                                                      |
| RATE-012 | A refundable security deposit, where used, shall be recorded as a distinct charge type and shall not be treated as platform or host revenue                                                                                                                       |
| PAY-013  | A payment intent shall expire, and expiry shall not by itself cancel the booking. It shall release the hold under the BOOK rules and leave the intent in a terminal, auditable state                                                                              |
| PAY-019  | A successful payment event for an expired or released hold shall not create a confirmed booking. It shall be routed to reconciliation with the payment recorded and the guest informed, and shall be resolved by either rebooking or refund by a finance operator |
| PAY-030  | The ledger shall be queryable to produce, for any booking, the complete history of amounts charged, refunded, commissioned and paid out, and this shall be the source for every receipt and statement                                                             |
| PAY-032  | A refund shall be initiated only against a verified settled payment, shall never exceed the net amount captured, and shall be recorded with its initiating reason and actor                                                                                       |
| PAY-033  | Refund requests shall be idempotent on the cancellation or amendment that caused them, enforced by a unique constraint                                                                                                                                            |
| PAY-034  | A refund shall be posted to the ledger when the provider confirms it, and a pending refund shall be visibly distinguished from a settled one in every interface                                                                                                   |
| PAY-035  | A failed refund shall be retried with backoff, shall alert finance after a configured number of failures, and shall never silently drop                                                                                                                           |
| PAY-036  | A refund that exceeds the available provider balance or is rejected shall move to a manual settlement queue with the obligation to the guest recorded in the ledger                                                                                               |
| PAY-037  | Partial refunds shall be supported, and the sum of partial refunds for one payment shall be constrained not to exceed it                                                                                                                                          |
| PAY-038  | Commission shall accrue against the agreement version in force at the transaction timestamp, and accrual shall be idempotent per transaction                                                                                                                      |
| PAY-039  | A commission accrual shall be posted to the ledger and shall be reversible only by a compensating posting, never by amendment                                                                                                                                     |
| PAY-040  | Cancellation or refund shall reverse the related commission according to the agreement's stated treatment, and that treatment shall be explicit rather than implied                                                                                               |
| PAY-041  | Commission statements per organization per period shall be producible from the ledger alone and shall reconcile to payouts                                                                                                                                        |
| PAY-042  | Commission on a referred transaction shall be attributable to the referring partner under the PRT family without double-counting against an agency commission                                                                                                     |
| PAY-043  | A payout shall be made only to a verified beneficiary that has passed its cooling-off period, and the beneficiary shall belong to the organization being paid                                                                                                     |
| PAY-044  | A payout shall require approval by at least two distinct authorised people, and the creator of a payout shall never be an approver of it                                                                                                                          |
| PAY-045  | Approval shall require step-up authentication and shall be audited with actor, amount, beneficiary and timestamp                                                                                                                                                  |
| PAY-046  | A payout shall be withheld where there is an open dispute, an unresolved reconciliation item, a pending moderation action, a suspended organization or a failed verification                                                                                      |
| PAY-047  | Payout execution shall be idempotent on the payout record, and a retry shall never disburse twice                                                                                                                                                                 |
| PAY-048  | Payout schedules shall be configurable, and the amount available shall be computed from the ledger rather than from booking records                                                                                                                               |
| PAY-049  | Changing a beneficiary shall suspend payouts until re-verification completes, and shall notify the organization administrator out of band                                                                                                                         |

## Impact: requirements amended, not withdrawn

| ID                 | What changes                                                                                                                                                                                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ORG-027            | A subscription grants capability: storefront tier, promoted placement, analytics depth, advertising credits, feed access, staff seats. It never grants, limits or meters a number of listings. The clause giving it "listing quotas" is withdrawn, and ORG-028, exceeding a quota, falls with it |
| ADS-020 to ADS-024 | Subscription billing stands, and is orthogonal to the listing fee. A tier never includes an allowance of listings, and no overage exists. An organization pays its subscription for capability and its listing fees per listing, and neither reduces the other                                   |
| INV-B10            | Withdrawn, not amended. Its statement is a receipt for any past booking, which a free reservation does not have. The property is kept as INV-B13, a fee receipt reproducible from the invoice's stored snapshot and the ledger alone. See _Settled by the product owner_ below                   |

## Impact on tests

No test changes because of this request. The fee requirements above are already proven
by the phase 7 evidence, and the withdrawn requirements keep their tests, which run
with `FEATURE_GUEST_PAYMENTS` on.

Two consequences of the withdrawal are recorded rather than fixed here, because both
are findings about proof rather than about requirements:

- INV-A2's confirmation races, INV-A4 and INV-A6 are proven on the dormant
  guest-payment path only. A free reservation re-proves INV-A1 to A3, A5 and A7, and
  INV-A6 has no live proof because a free reservation is not amended today.
- INV-D7 is not proven for payment details on public, partner, index and moderator
  surfaces.

## Impact on the phase plan

Phase 7 was rebuilt around this change and is closed. Phase 8's subscriptions section
is already written to the amended ORG-027 and ADS-020 to ADS-024. No other phase moves.

## Gates

CHG-002 requires a gate owner's approval where a change touches money. This request
reduces the platform's exposure to money rather than extending it: it removes custody,
guest refunds, commission and payouts from scope. No gate owner's approval is carried,
and `[GATE-PSP]` still governs whether a listing fee can be collected at all.

## Settled by the product owner, 2026-12-14

These follow from the change rather than being part of it, and were decided on the day
this request was raised.

**The withdrawals checked against the ADR's own rule are confirmed.** ADR-0010 withdraws
guest money. Its list of identifiers was written against reconstructed text, so the list
and the rule disagreed. The rule governs. Seven rows it named are not guest money and are
back in scope: BOOK-028, BOOK-029, BOOK-031, BOOK-037, BOOK-040, BOOK-042 and PAY-001.
Seven it did not name are guest money and are withdrawn above: ORG-024, ORG-025, ORG-026,
ORG-028, BOOK-032, BOOK-039 and PAY-030.

**LEAD-021 and RATE-012 are withdrawn.** A reservation fee or holding deposit on a sale or
long lease, and a security deposit, both mean holding a guest's money. That is what this
change removed from scope, and either would need a provider and most likely an escrow
licence.

**RATE-014 stays in scope, not built.** Showing a price converted to another currency is
display, not custody, so this change does not touch it. No conversion enters an invoice or
the ledger, which FEE-018 already settles; what a listing's page shows a browsing guest is
a separate matter.

**BOOK-019 is restored in part.** Its first branch, confirmation on a verified payment
event, is withdrawn with the rest of guest payment. Its second branch, an explicitly
configured pay-later or pay-on-arrival policy recorded on the booking, is exactly what was
built: every free reservation records `collection = off_platform`, and
`bookings_confirmed_is_paid` admits a confirmed booking only when it is paid or
off-platform. It is listed under amendments rather than withdrawals.

**INV-B10 is withdrawn, and the fee receipt becomes an invariant in its own right.** The
specification's INV-B10 is a receipt for any past booking. Under this change a guest pays
nothing, so a booking has no receipt, and keeping INV-B10 would mean proving a property of
a path that is switched off. The property itself is not abandoned: a fee receipt is
reproducible from the invoice's stored snapshot and the ledger alone, which FEE-009
already requires and the phase 7 evidence already proves. It is raised as **INV-B13** so
that the invariant family still covers reproducible receipts.

**A free reservation may be amended.** Amendment was refused because an amendment might
owe money. A free reservation has no difference to collect, so the reason is gone. What
refusal causes instead is a guest who needs to move one day cancelling and re-requesting,
which releases the nights to somebody else in between: a worse inventory outcome for the
guest, the host and the platform. An amendment is one transaction that releases the old
nights and claims the new ones under INV-A. BOOK-029, BOOK-030 and BOOK-031 apply to free
reservations, not only to the dormant guest-payment path.

### Work this creates

Neither item is done by this request.

| Work                                                                                                              | Why                                                                                               |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Raise INV-B13 in `invariants.md` and the matrix, pointing at FEE-009's existing proof, and withdraw INV-B10's row | An invariant row is not created by a change request; it is created with its evidence attached     |
| A slice allowing a free reservation to be amended                                                                 | It also gives INV-A6 a live proof, which it lacks today because a free reservation is not amended |

## Revision history

| Version | Date       | Change                                                                                                                            |
| ------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 1.0     | 2026-11-16 | Initial specification                                                                                                             |
| 1.1     | 2026-12-14 | CR-001: free reservations; revenue from listing fees. 29 requirements added, 34 withdrawn, ORG-027 and ADS-020 to ADS-024 amended |
