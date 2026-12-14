# Correctness invariants

Five properties that must hold at all times. They are the reason this codebase spends
effort on database constraints, transaction discipline and negative tests rather than on
feature count.

Each one states the property, the harm it prevents, the mechanism that enforces it, what
is explicitly not acceptable as a substitute, and the evidence required before a feature
touching it is called complete.

**A code review is not evidence.** A passing test whose output is recorded is.

Source: SRS-PMTP-001 section 24.

---

## INV-A: inventory is never double-sold

**Property.** For any unit and any local calendar date, the number of confirmed bookings
plus requested bookings plus live holds consuming that date never exceeds the capacity
available for that date. A requested booking is a free reservation awaiting the listing
organization's answer (ADR-0010); it holds its nights until accepted, declined or past
its deadline.

**Harm prevented.** Two guests confirmed into one room. A host forced to turn someone away
on arrival, in a different country, at night.

**Mechanism.** Database-anchored serialization:

- An exclusion constraint over unit and date range for single units, using `btree_gist`.
- An atomic conditional capacity decrement with a check constraint for pooled units.
- The allocation row written in the same transaction as the hold or the booking.

**Not acceptable.** An application-level availability check followed by a write. An
advisory lock held in Redis. A read-then-write without serialization. Optimistic retry
with no database constraint behind it.

**Evidence required.**

| ID     | Demonstration                                                                            |
| ------ | ---------------------------------------------------------------------------------------- |
| INV-A1 | Concurrent hold requests for the last available unit produce exactly one success         |
| INV-A2 | A high-concurrency confirmation loop never produces two overlapping confirmed bookings   |
| INV-A3 | A pooled unit of capacity _n_ never allocates more than _n_ on any date under load       |
| INV-A4 | An expired hold releases its allocation, and a late payment does not revive it           |
| INV-A5 | A reaper outage cannot let an expired hold block inventory                               |
| INV-A6 | An amendment acquires new dates before releasing old ones, and fails with no side effect |
| INV-A7 | An inbound external channel booking passes through the same serialization                |

INV-A6 holds for free reservations since CR-001 let a guest amend one. The move is one
transaction, and the allocation's guard takes the new nights before it gives back the old,
so a night the amendment gives up is free to nobody until the amendment commits.

---

## INV-B: payment accounting is auditable and never client-determined

**Property.** Every monetary position is derivable from immutable postings that balance.
Every posting traces to a verified provider event or an audited internal decision. No
client input determines an amount or a paid status.

**Harm prevented.** A listing published without its fee, by editing an amount in the
browser or forging a payment notice. Money that cannot be explained to a provider, an
auditor or the organization that paid it.

**What money this covers.** Since ADR-0010, the money the platform takes is the listing
fee paid by owners and agencies. Guests reserve for free and settle with the owner or
agency off the platform. The guest-payment path built in phases 6 and 7 is switched off
and kept; its evidence items below are withdrawn, and their tests still run against the
dormant code.

**Mechanism.** Server-side pricing from stored snapshots. Cryptographic webhook
verification over the raw body. Unique constraints on provider event identifiers and
idempotency keys. Double-entry postings with a balance check at write time. Compensating
entries for corrections. Scheduled reconciliation against the provider's own report.

**Not acceptable.** Updating a ledger row. Trusting a client-supplied amount. Marking a fee
paid, or confirming anything, on a browser redirect. Deriving a revenue figure from
invoice or booking records rather than from the ledger.

**Evidence required.**

| ID      | Demonstration                                                                         |
| ------- | ------------------------------------------------------------------------------------- |
| INV-B1  | A client-supplied amount differing from the server total is rejected and logged       |
| INV-B2  | A webhook with a forged or absent signature changes no state and raises an event      |
| INV-B3  | A duplicate webhook delivery produces exactly one effect                              |
| INV-B4  | An out-of-order event never overwrites newer known state                              |
| INV-B5  | Withdrawn (ADR-0010): a guest payment after hold expiry. Proven before withdrawal     |
| INV-B6  | Every posting balances, and a trial balance for any date reconciles                   |
| INV-B7  | Withdrawn (ADR-0010): a guest refund issued once. Proven before withdrawal            |
| INV-B8  | Withdrawn (ADR-0010): commission accrual. Proven before withdrawal                    |
| INV-B9  | Withdrawn (ADR-0010): payout separation. The platform pays nobody out                 |
| INV-B10 | Withdrawn (CR-001): a receipt for any past booking. A guest pays nothing: see INV-B13 |
| INV-B11 | A fee comes from the schedule in force at invoicing, never from the client            |
| INV-B12 | One paid invoice grants exactly one period, under duplicate and concurrent delivery   |
| INV-B13 | A fee receipt is reproducible from the invoice's stored snapshot and the ledger alone |

INV-B1 to INV-B4 were proven for guest payments in phases 6 and 7, and are proven again
for fee payments: the mechanism is the same port, inbox and ledger.

INV-B13 is CR-001's. The specification's INV-B10 asks that a receipt for any past booking
be reproducible from stored snapshots and ledger entries alone. A free reservation takes no
payment and has no receipt, so CR-001 withdrew INV-B10 and raised the same property for
the money the platform does take: a fee receipt is rebuilt on every read from the
invoice's stored figures and its ledger posting, and refused when the two disagree.

**A coupling to read before changing `listing_fee_invoices_one_open`.** INV-B12 and
FEE-021 rest on two checks that take no lock. Each is safe only because
`listing_fee_invoices_one_open` lets a listing hold one unpaid invoice at a time:

- **`listing_fee_periods_no_overlap`**: no two periods of a listing still cover one date.
  Since phase 7 slice 6 it is a trigger check over live ranges, not an exclusion
  constraint.
- **`listing_fee_invoices_one_per_period`**: no invoice is issued for dates another
  invoice of the listing still covers. Since phase 7 slice 7 it is a trigger check, not
  a unique index.

A trigger check reads what had committed when its statement began. Two writes for one
listing that each passed it, blind to the other, would both commit. `one_open` is what
stops that:

- **Period grants cannot race.** A period is granted only by paying an invoice, and
  only one invoice per listing is unpaid at a time.
- **Invoice inserts cannot race.** A second insert waits on the first one's entry in the
  `one_open` index, and is refused once the first commits.

**There is deliberately no concurrent test of overlap.** Under `one_open` the race
cannot be set up, so if `one_open` is ever relaxed, no test fails. Relaxing it would
make both checks unsafe at once. That includes letting an organization pay for two
months up front, or hold an invoice for each of two periods. Whoever relaxes it must:

- first give both checks a lock, for example a per-listing advisory lock taken by every
  invoice insert and period grant, or turn them back into constraints;
- add the concurrent test that the coupling makes impossible today.

The slice 3 migration (`1796460000000-ListingFees`) says the same in its header, beside
`one_open`.

---

## INV-C: location sharing is consented, task-bounded and revocable

**Property.** A location sample is distributed only to a named participant of an
authorized, live task, only while a valid unexpired consent exists, and never after
termination by any cause.

**Harm prevented.** A person's live position visible to someone with no right to it, or
still visible after they revoked consent. This is the most sensitive data the platform
holds and the hardest to take back once leaked.

**Mechanism.** A session bound to exactly one task. Affirmative per-session consent with a
stored record. A hard expiry. Authorization re-evaluated on every join and every message
against current state, not connection-time state. Unguessable room identifiers. Automatic
termination on seven named causes. Minimal raw retention with audited deletion. Every
access logged.

**The seven termination causes.** Consent revoked, session expired, task completed, task
cancelled, assignee reassigned, account suspended, organization suspended. Each needs its
own test.

**Not acceptable.** Authorization evaluated only when the socket connects. Inherited or
bundled consent. Enumerable rooms. Indefinite route history. Location in logs, analytics,
partner payloads or a moderator's view.

**Evidence required.**

| ID      | Demonstration                                                                         |
| ------- | ------------------------------------------------------------------------------------- |
| INV-C1  | No location is delivered after consent revocation, within the stated latency          |
| INV-C2  | No location is delivered after session expiry                                         |
| INV-C3  | No location is delivered after task completion or cancellation                        |
| INV-C4  | No location is delivered to a previous assignee after reassignment                    |
| INV-C5  | No location is delivered after account or organization suspension                     |
| INV-C6  | A non-participant cannot join or read a session by any means, including guessing      |
| INV-C7  | A reconnecting client is re-authorized against current state                          |
| INV-C8  | A late-arriving or replayed sample for a terminated session is discarded              |
| INV-C9  | Raw samples are deleted on schedule, with the run recorded and counted                |
| INV-C10 | Location appears in no log, trace, analytics event, partner payload or moderator view |

Live tracking stays behind `FEATURE_LIVE_TRACKING`, off by default, until the data
protection impact assessment is signed off.

---

## INV-D: a listing always has verifiable authority behind it

**Property.** A publicly visible listing always has, at that moment, an active
organization, in-date required verification, a valid licence where the market requires
one, either ownership or a live mandate covering that property and that intent, and,
since ADR-0010, standing for its listing fee. Standing, as the product owner settled it on
2026-12-13: no fee in force for its intent, so nothing is owed; or a paid period covering
the present, as far as no chargeback has ended it; or, for a listing already published
when the first fee for its intent took effect, that fee's first period, unless a payment
for the listing was charged back. A fee is owed in the platform's billing currency, so
the currency a listing is priced in changes none of this (amended 2026-12-13, ADR-0010).

**Harm prevented.** A property marketed by someone with no right to market it, including
after the owner revoked their mandate.

**Mechanism.** One atomic publish gate evaluated inside the publish use-case, returning
every unmet condition rather than the first. Continuous re-evaluation that withdraws on
loss of any condition. A published state that cannot be written directly.

**Not acceptable.** A gate check split across controllers. A `published` state set by a
direct write. A stale mandate left in force because a scheduled job failed quietly.

**Evidence required.**

| ID     | Demonstration                                                                        |
| ------ | ------------------------------------------------------------------------------------ |
| INV-D1 | Publication is denied with a complete list of unmet conditions when any one fails    |
| INV-D2 | Mandate revocation withdraws dependent listings within the stated period             |
| INV-D3 | Licence expiry withdraws listings and blocks new publication and viewing assignment  |
| INV-D4 | Organization suspension removes listings from search, feeds and direct links         |
| INV-D5 | A direct state write bypassing the gate is impossible through any endpoint           |
| INV-D6 | No interface describes an accepted offer as a completed transfer of title            |
| INV-D7 | Identity evidence and title documents never reach a public, partner or index surface |
| INV-D8 | A listing is visible only while it stands for its listing fee (ADR-0010)             |

---

## INV-E: no partnership or integration is claimed without authorization

**Property.** A partner reads only its approved scope, and no interface anywhere states or
implies an integration that lacks a contract, credentials and passing tests.

**Harm prevented.** A data leak to a partner. A false commercial claim about an
integration with a named marketplace.

**Mechanism.** Empty default scope. Serialisation allowlists rather than entity
serialisation. Per-partner credentials and rate limits. Feature flags off by default for
channel synchronization. An explicit unconfigured status in the back office.

**Not acceptable.** A partner response built by serialising an entity. A flag enabled
without recorded gate evidence. A "connected" label driven by anything other than a live
credential check.

**Evidence required.**

| ID     | Demonstration                                                                          |
| ------ | -------------------------------------------------------------------------------------- |
| INV-E1 | A partner cannot read a field outside its scope, and a new entity field is not exposed |
| INV-E2 | A partner cannot read another partner's data or reach a non-partner endpoint           |
| INV-E3 | No seeker, guest or agent personal data appears in any partner payload                 |
| INV-E4 | An unconfigured channel adapter reports unconfigured, never connected or syncing       |
| INV-E5 | No string anywhere claims an active integration with a named marketplace               |
| INV-E6 | Referral attribution is signed, and one conversion is never attributed twice           |

---

## How evidence is recorded

1. Write the test in the suite where it can actually fail. Concurrency and constraint
   tests belong in the integration suite, against a real engine. A fake database cannot
   refuse an overlapping booking.
2. Name the invariant ID in the test name or its describe block, so `grep INV-A` finds
   every proof.
3. Record the test path in `docs/requirements/traceability-matrix.md` against the
   requirement, in the same commit as the code.
4. A phase does not close until every invariant it touches has green evidence.
