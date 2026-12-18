# ADR-0010: Free reservations; revenue from listing fees

- **Status:** Accepted
- **Date:** 2026-12-10
- **Decided by:** the product owner
- **Amended:** 2026-12-11. Its three open questions settled, and its relation to
  subscriptions; see "Settled after acceptance". 2026-12-13: what gates publication
  while production cannot collect a fee. 2026-12-13, later: scheduling while collection
  is off, the billing currency, and a charged-back fee payment. 2026-12-14: an invoice is
  for the earliest dates a listing does not cover. 2026-12-15: phase 8's answers, on the
  booking-money figures, a referral commission, the custody reading, collection being off,
  and three subscription rules. 2026-12-15, later: an upgrade keeps the month already paid
  for, replacing that day's first upgrade rule; listing fees pause while collection is
  off; and why a subscription's chargeback gap is not invoiced. 2026-12-15, later
  still: an upgrade is carried by one invoice before a downgrade takes effect, and an
  overdue listing's days are not invoiced. 2026-12-16: an immediate upgrade is the
  organization's, once until paid for; upgrading every other month is accepted; and a
  subscriber's pause days are not a listing's overdue days. 2026-12-18: a chargeback of
  the invoice that paid for an immediate upgrade gives the courtesy back
- **Requirements:** BOOK-019, BOOK-020, BOOK-028, BOOK-029, BOOK-031, BOOK-037, BOOK-040 to
  BOOK-042, PAY-001, PAY-013, PAY-019, PAY-032 to PAY-049, INV-B; new rows FEE-001 to
  FEE-016 and BOOK-043 to BOOK-046 (`[DERIVED]`); ADS-020 to ADS-024 re-pointed in
  phase 8; ANL-011, PRT-021, FEE-013, FEE-017 and ADS-021 to ADS-025 settled on 2026-12-15;
  ADS-021 to ADS-025 revised, and FEE-010 to FEE-012, FEE-020 and INV-D8 settled, later
  that day; ADS-021 to ADS-023 and ADS-025 amended, and FEE-012 settled, later still;
  ADS-021 to ADS-025 settled on 2026-12-16; ADS-022 amended, with FEE-019, on 2026-12-18

## Context

The phase 6 and phase 7 prompts were written for one business model: the platform sells
short stays as a merchant of record and keeps a commission. Under that model the guest
pays the platform, a booking is confirmed only by a verified payment, and the platform
refunds guests and pays hosts and agencies out. Phases 6 and 7 built most of it:

- payment intents;
- signed webhooks;
- the ledger;
- commission accrual;
- refunds;
- payout details.

All of it runs against the sandbox only. `SRS-PMTP-001` is not in this repository, so
nothing contradicted the prompts.

The product owner has said that is not how the business works:

- **Guests reserve for free.** Payment for a stay is settled between the guest and the
  property owner or agency, off the platform.
- **Revenue is a listing fee.** Owners and agencies pay the platform to be listed, at a
  rate the platform's administrators set.

Building on the merchant-of-record model would have the platform holding guests' money
and owing it to suppliers. Neither is something this business does.

## Options

**Carry on as the prompts say.** Rejected: it builds custody, refund and payout
obligations the business does not have, and nothing that earns its revenue.

**Delete the guest-payment code.** Clean, and it loses tested work that a later product
decision might want back. Retiring the tables also needs forward-only migrations whose
only purpose is removal. The product owner chose not to.

**Switch the guest-payment path off and keep it; reuse the money machinery for listing
fees.** Chosen. The parts that do not depend on who pays are needed unchanged:

- the payment port and the sandbox;
- signature verification over the raw body;
- the verbatim inbox and idempotency;
- the ledger and its trial balance.

Only the payer changes: an organization paying the platform instead of a guest.

## Decision

**Reservations.** Making a reservation charges the guest nothing. A short-stay
reservation keeps everything INV-A requires: quote, hold, server price, the serialised
claim on the nights. Its outcome differs:

1. It is requested. Its nights stay claimed while it waits.
2. The organization that listed the stay accepts or declines it within **24 hours**. Its
   members who may already record a stay can answer (BOOK-027).
3. Unanswered by then, it expires and its nights are released.
4. Accepted, it is confirmed, with the guest-and-host lifecycle phase 6 built: amendment,
   cancellation by either side, recorded stay.
5. The cancellation policy is still captured and shown, as the terms the guest and the
   host agreed. The platform refunds nothing, because it took nothing.

**Guest payment is switched off, not removed.** In phase 7 slice 2 it moves behind its
own flag, `FEATURE_GUEST_PAYMENTS`, which is off in every environment and refused at boot
in production. That covers:

- payment intents for bookings;
- confirmation by payment;
- commission accrual;
- guest refunds;
- payout details (slice 5a);
- the payout work of slice 5b, which was never merged and is not to be merged.

The integration suite turns the flag on for those specs alone, so the code stays proven
while it is dormant. `FEATURE_PAYMENTS` keeps its meaning (collection is possible at all)
and now gates listing-fee collection.

**Listing fees.**

- **Who sets the fees:** platform administrators set them: one fee per listing intent
  (sale, long-term rent, short stay) per currency. Fees take effect from a date, and
  earlier fees are kept, not overwritten.
- **Period:** one month, paid in advance. No part-month charges, no proration.
- **Who pays:** the organization that lists, owner or agency, for each listing. The
  amount comes from the schedule in force when the invoice is issued, never from the
  client.
- **Payment:** through the payment port, confirmed only by a verified provider event,
  applied once.
- **The ledger:** each payment posts as platform revenue (debit provider clearing, credit
  platform revenue).
- **The publish gate:** a listing publishes only with a paid period covering the present.
  When a period ends unpaid, the listing is withdrawn at the end of the period. Renewal
  pays the next period.

**What stays true.**

- **INV-B:** money is server-computed, provider-verified and recorded in an immutable
  ledger. The ledger's rules are unchanged (ADR-0004).
- **No custody:** the platform holds no client money, takes no deposits and is no escrow
  agent.

## Consequences

- **Good:**
  - The platform never holds a guest's money, so no refund, chargeback or payout
    obligation to guests or suppliers arises.
  - Most of the phase 7 machinery carries over unchanged.
- **Bad:**
  - **Dormant code to maintain.** It is tested behind its flag, but it is code nobody
    runs. Revisit after a period with no request to revive it, and remove it then with
    forward-only migrations.
- **INV-A:** a held reservation now blocks nights while the listing organization decides.
  The 24-hour window bounds how long a slow or absent host can hold a unit.
- **Requirements withdrawn.** The traceability matrix marks the guest-money rows
  `withdrawn` with this record as the reason. Their code and tests remain as evidence of
  the dormant path. New rows (`FEE-*`, `BOOK-043` on) are `[DERIVED]` from this decision
  until `SRS-PMTP-001` is available to reconcile them.
- **Settled after acceptance.** Answers the product owner gave later, recorded here so the
  decision and its answers stay in one place. None changes the decision above or its
  status. The first three were this record's open questions, and each answer keeps its
  default. The fourth was raised by the phase 7 prompt.
  - **Tax on listing fees: none is charged.** Decided by the product owner on
    2026-12-11, replacing the open question and its default of the same answer.
    - No tax is a decision about what the platform charges. It is not a reason to make
      tax impossible to express.
    - The fee and the tax stay separate concepts:
      - Each scheduled fee records its tax treatment, which is `none`.
      - Each invoice records the fee amount and the tax amount as separate figures,
        with the total as their sum. The tax amount is zero, written explicitly rather
        than implied by a missing figure.
      - A receipt renders no tax line while the tax is zero.
    - If VAT or another tax is ever required, it arrives as a new tax treatment and a
      new line on the invoice. Invoices already issued keep their recorded zero and
      read exactly as they did. Adding a tax must never need a migration that
      reinterprets an issued invoice.
    - Requirement FEE-014.
  - **A listing withdrawn mid-period gets no fee back.** Decided by the product owner on
    2026-12-11. This holds whether moderation withdrew it or it lost its mandate.
    - Why:
      - The organization had the listing published for the part of the period it held
        it.
      - This record removed every refund obligation the platform had. Bringing one back
        for a part period would also bring back partial amounts, provider refunds and
        reversal postings.
    - "No refund" is only half of it. The other half:
      - The listing stops being published at once.
      - The current paid period is not extended to make up the lost time.
      - The organization is not invoiced for the next period while the listing stays
        withdrawn.
    - Requirement FEE-015.
  - **A fee change applies from the next invoice only.** Decided by the product owner on
    2026-12-11.
    - It never applies to a period already invoiced. That holds for a decrease as well
      as an increase.
    - This follows from INV-B11: a fee comes from the schedule in force at invoicing, so
      an issued invoice keeps the fee it was issued with.
    - A retroactive decrease would mean issuing refunds, which this record removed.
    - Requirement FEE-016.
  - **Subscriptions and listing fees stay orthogonal.** Decided by the product owner on
    2026-12-11.
    - A subscription buys capability, never listing count: promoted placement,
      analytics depth, storefront features, advertising credits.
    - Nowhere in the system is there a listing allowance, a quota or an overage.
    - Every published listing is billed per listing per month under this record,
      whatever the organization's subscription tier. A tier never changes:
      - what a listing costs;
      - how many listings an organization may publish;
      - whether a listing is invoiced.
    - **Why. Do not reconcile the two.**
      - An allowance model and a per-listing model are two prices for the same thing.
      - Reconciling them would need quota tracking, behaviour at the quota edge,
        mid-period downgrades, and quota changes against periods already invoiced.
      - It would also need a decision on whether listings beyond the allowance are
        charged or refused.
      - None of that exists if a tier grants no listings.
    - **Phase 8 re-points ADS-020 to ADS-024 rather than contradicting this record.**
      - Their requirement text describes tiers by features and credits, never by
        listing counts.
      - Any text rewritten is marked `[DERIVED]`, and every row touched is listed.
    - If a later product decision moves listing revenue to plan allowances, that
      supersedes the revenue half of this record and needs its own decision record. It
      is never a quota added to the per-listing system.
  - **Publication is gated on a fee being in force, not on `FEATURE_PAYMENTS`.**
    Decided by the product owner on 2026-12-13, answering the question phase 7 slice 3's
    evidence raised: with `FEATURE_PAYMENTS` off in production until [GATE-PSP], a gate
    on a paid period would have let production publish nothing.
    - **What gates publication:** whether a fee is in force for the listing's intent
      and currency.
      - No fee scheduled means nothing is owed, and the listing publishes. That is the
        `LISTING_FEE_NOT_SCHEDULED` path slice 3 already has.
      - Once a fee is in force, publication needs a paid period covering the present.
    - **Production** publishes normally until a platform administrator schedules the
      first fee. It enforces that fee from the moment it takes effect, with no deploy and
      no code change.
    - **Scheduling a fee never withdraws a listing that has never been invoiced.**
      - The first fee for an intent starts the invoicing, and the response window, for
        the listings it covers.
      - A listing is withdrawn only after an unpaid period has ended, through the publish
        gate's withdrawal path.
      - A catalogue already published when the first fee takes effect is invoiced, not
        withdrawn.
    - **INV-D8** reads accordingly. A listing is visible only while one of these holds:
      - no fee is owed for it;
      - a paid period covers the present;
      - it was already published when the first fee for its intent and currency took
        effect, and that fee's first period has not yet ended.
    - **FEE-015 is unchanged.** A listing withdrawn mid-period by moderation or a lost
      mandate gets no fee back, no extension and no invoice while withdrawn, and its
      publication stops at once.
    - Requirements FEE-010, FEE-011, FEE-012 and INV-D8.
  - **Scheduling a listing fee is refused while fee collection is off.** Decided by the
    product owner on 2026-12-13, answering the first question phase 7 slice 5's
    evidence raised.
    - **Why:**
      - The schedule is append-only and immutable, and a fee is greater than zero. A
        fee scheduled by mistake cannot be withdrawn.
      - In production, with `FEATURE_PAYMENTS` off, such a fee would stop publication
        of its intent at once. A month later it would withdraw every listing it covers,
        with nobody able to pay.
    - **Where:** the refusal is in the use case, with its own error code, not only on
      the route.
    - New requirement FEE-017 (`[DERIVED]`).
  - **A listing fee is not tied to the listing's price currency.** Decided by the product
    owner on 2026-12-13, answering the second question phase 7 slice 5's evidence
    raised: a listing priced in a currency with no fee owed nothing, so repricing
    avoided the fee.
    - **Fees are scheduled per intent.** They are quoted and invoiced in the platform's
      own billing currency. That currency is configured, not chosen per listing.
    - **A listing's price currency does not affect what its organization owes.**
      Changing it avoids nothing.
    - **No conversion and no exchange rate** enters an invoice or the ledger.
    - **Done now, not carried forward.** Nothing is live and no fee is scheduled, so
      this is a new forward-only migration and a contract change in this phase.
    - FEE-001, FEE-004, FEE-010 and INV-D8 read "for its intent" where they read "for
      its intent and currency". New requirement FEE-018 (`[DERIVED]`).
  - **A charged-back fee payment withdraws the listing.** Decided by the product owner
    on 2026-12-13, answering the question the phase 7 prompt left for slice 6.
    - **What the chargeback does:**
      - A reversal is posted.
      - The period the payment bought is ended.
    - **Periods stay immutable.** A period is never deleted or edited. Its ending is
      recorded beside it.
    - **What happens to the listing:**
      - It fails the publish gate.
      - It lapses as `fee_lapsed`, through the path slice 5 built.
      - It stays invoiceable, so it can be paid again and return.
    - Requirements PAY-053, PAY-054, FEE-011 and INV-D8. New requirement FEE-019
      (`[DERIVED]`).
  - **A listing is invoiced for the earliest dates it does not currently cover,** not for
    the dates after its last period. Decided by the product owner on 2026-12-14,
    answering the gap phase 7 slice 6's evidence raised.
    - **The gap it closes:**
      - A period charged back while the next one is already paid leaves dates in the
        middle that nothing could bill.
      - The listing sat down until the next period arrived on its own.
      - Billing the earliest uncovered dates closes that gap, and every other gap,
        without a special case for chargebacks.
    - **The rule:**
      - The next invoice starts at the first date, from today in the property's
        calendar, that no paid period still covers. What a period still covers is its
        range after any chargeback (FEE-019).
      - It runs one calendar month from there, or up to the start of the next paid
        period if that comes sooner. It never overlaps a period the listing already
        holds.
      - A listing covered continuously for more than a month ahead is not invoiced, as
        before.
    - **A replacement invoice costs the full monthly fee. There is no pro-rating.**
      - An invoice that covers fewer dates than a month, because a paid period follows
        it, is charged the whole monthly fee in force.
      - **This is intended, not a defect.** "No part-month charges, no proration" in the
        decision above still holds for the charge. What changes is only that a period
        may be shorter than a month.
      - Pro-rating, if it is ever wanted, is a new stored field on the invoice and a new
        rule for new invoices. It is never a reinterpretation of an invoice already
        issued. Tax was handled the same way (FEE-014).
    - Requirements FEE-004, FEE-012 and FEE-019. New requirement FEE-021 (`[DERIVED]`).
  - **Of the booking-money figures, commission and host earnings are withdrawn. Gross
    booking value stays, as the value of stays reserved.** Decided by the product owner on
    2026-12-15, answering the question phase 8 slice 5's evidence raised under ANL-011.
    - **Withdrawn as guest money:** platform commission and host earnings. Under this
      record the platform takes no money for a stay, so neither has anything to be
      computed from.
    - **Kept:** gross booking value. A reservation still carries a server-computed
      `StayPriceSnapshot`, although nobody pays the platform, so the value of the stays
      reserved can be computed.
      - **It is renamed** the value of stays reserved, or an equivalent, so that it cannot
        be read as revenue.
      - **It is never summed into platform revenue.** Platform revenue comes from the
        ledger alone.
    - Requirement ANL-011.
  - **A referral commission is deferred, not withdrawn.** Decided by the product owner on
    2026-12-15, answering the question phase 8 slice 5's evidence raised under PRT-021.
    - `earnedCommission` stays `null`.
    - **A referred guest generates no platform revenue,** so there is nothing to share.
    - **A partner that refers an organization which then pays listing fees does.** If a
      commission is ever built, its basis is the listing-fee revenue of the organizations
      a partner referred, never reservations. This is recorded so that the question is
      not reopened from scratch.
    - Paying anything out needs `[GATE-PSP]`.
    - Requirement PRT-021.
  - **FEE-013's reading is accepted.** Decided by the product owner on 2026-12-15,
    answering the question phase 8 slice 2's evidence raised.
    - "The platform collects listing fees only" means no custody, no deposit-taking and
      no lending.
    - Subscription revenue (ADS-023) and advertising revenue (ADS-017) stand.
    - Requirement FEE-013.
  - **Advertising and subscriptions stay refused while fee collection is off.** Confirmed
    by the product owner on 2026-12-15.
    - Phase 8 added both refusals by analogy with FEE-017, without being asked:
      `ADVERTISING_BILLING_OFF` and `SUBSCRIPTION_BILLING_OFF`.
    - The analogy was right. Nothing changes.
  - **A subscription upgrade takes effect at once.** Decided by the product owner on
    2026-12-15, answering the question phase 8 slice 3's evidence raised.
    - It starts a fresh monthly period, invoiced at the new price.
    - There is no proration, and no refund of the old period's remainder.
    - This is the rule this record set for listing fees ("one month, paid in advance; no
      part-month charges, no proration"). The two do not differ.
    - Built in the pull request that closes phase 8. Requirements ADS-021, ADS-023 and
      ADS-025.
    - **Replaced later the same day** by "A subscription upgrade keeps the month already
      paid for", below. The product owner withdrew this rule, and its reason. Both stay
      here so that the reason for the change can be read beside what it changed.
  - **A lost dispute on a subscription payment ends the period it paid for.** Decided by
    the product owner on 2026-12-15.
    - Until now it was queued for finance and reversed nothing. That contradicted
      FEE-019, under which a charged-back fee reverses the payment and ends its period by
      a record beside it, never edited.
    - Subscriptions follow FEE-019, with the same shape and the same immutability: the
      payment is reversed, the period's ending is recorded beside it, and the
      entitlements end with the period.
    - It is proven as FEE-019 was, with concurrent transactions and a mutation run.
    - Built in the pull request that closes phase 8. Requirements ADS-023 and FEE-019.
  - **Dunning pauses while fee collection is off.** Decided by the product owner on
    2026-12-15, answering what phase 8 slice 3's evidence noted: switching
    `FEATURE_PAYMENTS` off with subscriptions live would run every one through dunning and
    lapse them all on day 14.
    - Collection being unavailable is not a customer failing to pay.
    - The dunning clock stops while collection is off and resumes when it is back. It
      does not reset.
    - A subscription already past day 14 when collection stops is not revived.
    - Built in the pull request that closes phase 8. Requirements ADS-024 and FEE-017.
  - **A subscription upgrade keeps the month already paid for.** Decided by the product
    owner later on 2026-12-15. It replaces "A subscription upgrade takes effect at once",
    above, which the pull request closing phase 8 built.
    - An upgrade grants the new version's entitlements at once.
    - The new price applies from the next invoice.
    - There is no fresh period, no proration and no refund. The month already paid for
      runs out on the better plan.
    - **Why the first rule was wrong.** It was borrowed from listing fees.
      - There, no refund on withdrawal is right, because it penalises leaving.
      - Applied to an upgrade, it penalises spending more. An organization that upgrades
        on a month's second day would lose the twenty-eight days it had already bought.
    - **This removes one consequence the phase 8 close raised.** An upgrade no longer
      creates an invoice, so nothing lapses fourteen days after one.
    - **A downgrade is unchanged.** It takes effect from the next month.
      - **Amended later the same day.** After an upgrade, a downgrade waits until one
        invoice has charged the upgraded price. See "An upgrade is carried by one invoice
        before a downgrade takes effect", below.
    - **An accepted window.** An organization can upgrade, use the difference for up to
      about three weeks, and cancel before the next invoice.
      - The product owner accepts this deliberately.
      - No guard is built against it.
      - **Amended on 2026-12-16: once per organization.** Cancelling and subscribing
        again no longer opens it a second time before an invoice at the upgraded price
        is paid. See "An immediate upgrade belongs to the organization", below.
    - Where the answer is silent, phase 8's evidence records how it is read: a month
      already paid in advance, and a trial, also run out on the better plan.
    - Requirements ADS-021, ADS-022, ADS-023 and ADS-025.
  - **Listing fees pause while fee collection is off, as subscriptions do.** Decided by
    the product owner later on 2026-12-15.
    - The clock that lapses a listing stops while collection is off. It resumes when
      collection is back, without resetting.
    - A listing already lapsed when collection stops stays lapsed.
    - **Why. The argument is stronger here than for subscriptions.**
      - A lapsed subscription removes capability.
      - A lapsed listing fee withdraws listings from the public catalogue.
      - Switching payments off must never take down the catalogue.
    - The pause and the resume are proven as they were for subscriptions.
    - Requirements FEE-010 to FEE-012, FEE-017, FEE-020 and INV-D8.
  - **A subscription's chargeback gap is not invoiced, unlike a listing fee's. This is
    deliberate.** Recorded by the product owner later on 2026-12-15. Nothing changes.
    - Subscriptions do not follow FEE-021.
    - **A listing fee's gap matters.** An uncovered listing goes dark, and the platform
      is owed for something that was published.
    - **A subscription is capability over time.**
      - When a chargeback ends it, the capability stops.
      - A returning customer starts a new period from then.
      - There is nothing to invoice for weeks nobody had access during.
    - Read without this reason, the difference looks like the inconsistency fixed earlier
      that day, when subscriptions were made to follow FEE-019. It is not one. Do not
      make subscriptions follow FEE-021.
    - Requirements ADS-023 and FEE-019, beside FEE-021.
  - **An upgrade is carried by one invoice before a downgrade takes effect.** Decided by
    the product owner later on 2026-12-15, answering the question phase 8's follow-ups
    raised: an upgrade followed at once by a change back held the dearer plan for the rest
    of the month at the cheaper price, and repeated monthly it held it indefinitely.
    - A downgrade requested before an invoice has charged the upgraded price applies from
      the invoice after the one that first charges it, not from the next one.
    - **An upgrade therefore always costs at least one month at the dearer rate.**
    - **This is not a change of mind about the accepted window.** The two look alike in a
      changelog, so the distinction is recorded here.
      - **The window accepted** is one partial month of the difference, once: an
        organization upgrades, uses the difference until the next invoice, and cancels.
        It stands, and no guard is built against it. Since 2026-12-16 "once" is held
        per organization, so a new subscription does not open it again (below).
      - **What was never accepted** is upgrading and changing back, repeated monthly.
        Each repeat bought another partial month of the difference, with no bound.
    - **Someone genuinely upgrading notices no difference.** An organization that
      upgrades and keeps the plan is invoiced as before. So is one that changes back
      after paying an invoice at the upgraded price.
    - Requirements ADS-021, ADS-022, ADS-023 and ADS-025.
  - **An overdue listing's days are not invoiced. This is deliberate.** Decided by the
    product owner later on 2026-12-15, answering the question phase 7's evidence raised
    when listing fees were made to pause. Nothing changes.
    - When an overdue listing pays, its new period starts that day. The days it stayed
      public while fee collection was off are never invoiced.
    - **Why.** The listing was public only because the platform could not take money.
      Billing someone for the platform's own outage is the wrong way round.
    - **It differs from FEE-021 on purpose.** FEE-021 bills dates a customer left
      uncovered. A collection outage is not that. Do not make overdue days follow
      FEE-021.
    - Requirements FEE-012 and FEE-021.
    - **It does not contradict a subscriber paying for its pause days** (2026-12-16,
      below).
  - **An immediate upgrade belongs to the organization, once until it is paid for.**
    Decided by the product owner on 2026-12-16, answering the second question the carry
    rule left open: an organization could upgrade, cancel before the next invoice,
    subscribe again at the cheaper price, and upgrade again, every month, holding the
    dearer plan at the full difference.
    - **The window accepted was "upgrade and cancel, once". "Once" is what made it
      acceptable.** Repeated through a new subscription it is the unbounded loophole
      again by another door, so the acceptance does not carry to it.
    - **The grace belongs to the organization, not the subscription.** An organization
      that has taken an immediate upgrade, and has not paid an invoice at the upgraded
      price since, does not get its next upgrade at once. That upgrade takes effect when
      its invoice is paid.
    - **One flag, checked once,** when an upgrade is asked for. Cancelling and
      subscribing again does not reset it.
    - **An honest customer never meets it.** One that upgrades pays the next invoice at
      the new price, and its next upgrade is at once again. A repeat gamer pays first.
    - Where the answer is silent, phase 8's evidence records how it is read: an upgrade
      that waits takes effect with the month its invoice pays for, and never before that
      invoice is paid.
    - Requirements ADS-021, ADS-022, ADS-023 and ADS-025.
  - **Upgrading every other month is accepted.** Decided by the product owner on
    2026-12-16, answering the first question the carry rule left open: an organization
    that upgrades on the first day of each month the change back takes effect holds the
    dearer plan nearly always, paying the two prices in turn.
    - **Known, bounded and accepted.** It is bounded at half the difference, and it costs
      the organization a deliberate action every month.
    - **Why it is not closed.** Every way of closing it adds state to the plan-change
      machinery, and the asymmetry it uses is inherent:
      - upgrades are immediate, because punishing an upgrade is bad;
      - downgrades are deferred, because an immediate downgrade is a refund by another
        name.
    - **Revisit it when a real customer is seen doing it,** and not before.
    - The test that pins it stays.
    - Requirements ADS-021, ADS-022 and ADS-025.
  - **A subscriber pays for its pause days, and that does not contradict an overdue
    listing's days going unbilled.** Decided by the product owner on 2026-12-16,
    answering the third question the carry rule left open. Nothing changes.
    - **The platform does not raise new charges for its own outage, and it does not
      discount a month a customer received in full.**
    - The listing case was an extra invoice raised after the fact for outage days. The
      subscription case is an ordinary month that happens to overlap one.
    - The sentence stands beside both behaviours, in both evidence files, so that a
      later reconciliation does not pair them up and make one match the other.
    - Requirements ADS-024, FEE-012, FEE-017 and FEE-021.
  - **A chargeback gives back the courtesy its payment bought.** Decided by the product
    owner on 2026-12-18, closing the limitation phase 8's evidence recorded on
    2026-12-16: a chargeback of the invoice that cleared the immediate-upgrade flag sets
    the flag again. The money came back, so the courtesy it bought goes back too.
    - **FEE-019's shape:** a record beside the payment, never an edit. The row the
      invoice carried stays as it was. The chargeback records the upgrade again beside
      it, with its version, instant and person, naming the chargeback.
    - **The carry rule reads the new row as it read the first.** Where the decision is
      silent, it is read so that a payment and a chargeback end the same way in either
      order: an invoice of the organization already paid since the upgrade, at its
      price, not charged back and carrying no other upgrade, carries it at once.
      Otherwise it is the flag again, and the next upgrade waits for its invoice.
    - **One month at the upgraded price pays for one courtesy:** an invoice carries at
      most one upgrade.
    - **The flag is one per organization.** If it is already set when the chargeback
      comes, by an upgrade taken since, it stays set and nothing more is recorded.
      Courtesies are not counted. That is the reading of "sets the flag again", and is
      the product owner's to revisit.
    - Requirements ADS-022 and FEE-019; phase 8's evidence, at its end.
