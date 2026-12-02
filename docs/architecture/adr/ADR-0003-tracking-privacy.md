# ADR-0003: Live tracking is narrow, consented and self-terminating

- **Status:** Accepted
- **Date:** 2026-12-02
- **Requirements:** TRK-016 to TRK-042, INV-C, LEG-009

## Context

The product dispatches an agent to meet someone at a property and shows that journey on a
map. That is the differentiator, and it is also the most sensitive data the platform will
ever hold: a named person's live position, on a channel that is hard to audit after the
fact.

A leak here is not a bug report. It is a safety incident and a regulatory one, and it
cannot be taken back.

Ghana's Data Protection Act, 2012 (Act 843) requires a lawful basis and registration
before processing. The engineering question is how to make the safe behaviour the only
behaviour the code can produce.

## Options

**A general location-sharing feature,** with a session that stays open and permissions
checked at connect time. Simple, and wrong in the way that matters: authorization decided
once at connect survives revocation, reassignment and cancellation.

**Device-level tracking of agents during working hours.** Richer operational data, and a
different product: workforce surveillance, with a different lawful basis, different
consent and a materially worse answer when someone asks what the platform does with it.

**A session bound to one task, with consent that expires.** Narrow, more code, and the
only version that can be explained in one sentence to a regulator or an agent.

## Decision

A tracking session exists only in relation to one authorized, scheduled task, and nothing
else.

1. **Bound to a task.** No session without a confirmed viewing, check-in or arrival task.
   Not creatable for a cancelled, completed or unconfirmed one, nor by a non-participant.
2. **Affirmative consent per session.** No implied, pre-ticked, bundled or inherited
   consent. Consent to one session never carries to another. The record stores the
   granting user, purpose, named recipients, grant time, expiry and capture mechanism.
3. **Hard expiry**, not exceeding a configured maximum relative to the appointment
   window. The session self-terminates without any client action.
4. **Authorization re-evaluated on every join and every message**, against current task
   membership, current consent and current expiry. Never against connection-time state, so
   a long-lived socket cannot outlive the permission that opened it.
5. **Seven termination causes**, each with its own test: consent revoked, expired, task
   completed, task cancelled, reassigned, account suspended, organization suspended.
6. **Minimal retention.** Raw precise samples are hard-deleted 24 hours after closure by a
   job whose runs are recorded with counts. No route history is kept. What survives is
   non-location: that a session existed, its task, participants, duration and outcome.
7. **Every access logged**, and the access log outlives the samples it describes.
8. **Never anywhere else.** Not in a log, a trace, an analytics event, a partner payload
   or a moderator's view. The redaction layer lists the coordinate field names so a
   careless call site cannot leak one.

Live tracking stays behind `FEATURE_LIVE_TRACKING`, off by default, until the data
protection impact assessment is signed off.

Degradation is a first-class path, not a fallback: manual travel status is always
available, every displayed position shows its age, a stale position is marked stale, and
ETA is a range with stated uncertainty rather than a promise.

## Consequences

**Good.** The blast radius of any single failure is one task, one window, one consent. The
privacy story is short enough to state honestly. Degradation works on the unreliable
mobile networks this will actually run on.

**Bad.** More code than a persistent channel. Re-authorizing every message costs a lookup,
mitigated by caching the decision for the session's lifetime and invalidating on
termination. Twenty-four hour retention means no historical route analysis, which is a
deliberate loss.

**Explicitly rejected.** Any behavioural assessment of an agent derived from location:
speed, route adherence, productivity scoring. Not built, and the data is not retained
long enough to build it later.

**Evidence required.** INV-C1 through INV-C10, including one test per termination cause
proving no delivery afterwards by any channel, including a replayed or late-arriving
sample.
