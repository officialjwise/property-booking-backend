# Phase 5: Enquiries, viewings and consented live tracking

> Paste into Claude Code at the repository root. Phase 3 must be complete. This phase
> carries the project's highest privacy risk; read ADR-0003 before writing any of
> section 3.

## Context

An enquiry is the sale and lease equivalent of a booking request, and the critical
difference is that **it never reserves anything**. A viewing is an appointment with a
person, not a booking. Conflating either with a reservation is how a user comes to
believe they have secured something they have not.

Live tracking is the product's differentiator and the most sensitive data it will hold.
It stays behind `FEATURE_LIVE_TRACKING`, off by default, until the data protection impact
assessment is signed off.

## Requirements to satisfy

**LEAD-001 to LEAD-026**, **TRK-001 to TRK-042**, **MSG-001 to MSG-011** (conversations,
enough to support a lead), **DAT-002** (scheduled retention).

## Build

### 1. Enquiries and leads (`src/modules/leads`)

- An enquiry requires a verified email or phone before delivery, to suppress anonymous
  abuse of supply-side contact details (LEAD-002).
- It records the listing, **the listing revision in force**, the intent, the source
  channel and any referral attribution (LEAD-003).
- One enquiry creates one lead. Repeats from the same user on the same listing within a
  configurable window append rather than duplicating (LEAD-004).
- **An enquiry never creates, implies or displays a reservation, a hold or a booking in
  any interface, field name or notification** (LEAD-005).
- Lead lifecycle per LEAD-007, with a reason code required on `lost`.
- Routing: manual or rule-based, and assignment only ever selects a member who is active,
  holds a role permitting lead work, and where licensing applies holds a valid licence
  (LEAD-009 to LEAD-011).
- A first-response service level per organization, escalating to the administrator on
  breach (LEAD-012).
- Reporting never mixes lead counts with booking or payment counts in one figure
  (LEAD-014). This matters more than it sounds; see ANL-008.

### 2. Offers

- Submitted against a sale or long-lease listing with amount, currency, conditions and
  expiry (LEAD-015).
- A counter is a new offer linked to its predecessor, preserving the chain (LEAD-017).
- **Acceptance is presented everywhere as the start of a process subject to contract, due
  diligence and legal completion. Never as a sale, a purchase, a transfer or a completed
  transaction** (LEAD-018, INV-D6). This is a `[GATE-LEGAL]` requirement: the wording is
  reviewed, not invented.
- The platform generates no document purporting to transfer an interest in land and
  presents no output as legal advice (LEAD-019).
- An offer is visible only to the offeror, the owning organization and the property
  owner, never to other prospective buyers (LEAD-022).

### 3. Viewings and tracking (`src/modules/viewings`, `src/modules/tracking`)

**Viewings**

- Lifecycle per TRK-002. **Never represented as a booking, a reservation or a payment in
  any interface, API field or report** (TRK-004).
- Slots stored and evaluated in the **property's** time zone, displayed to each party in
  their own with the zone named (TRK-005).
- One responsible assignee at a time, with the full assignment history retained
  (TRK-009). Assignment restricted to active members of the mandate-holding organization
  with a valid licence where required (TRK-010).
- Travel status as discrete append-only events, **always updatable manually, with no
  dependence on location data** (TRK-012, TRK-013, TRK-015).
- Arrival check-in is manual; geofence confirmation is advisory and never blocks it
  (TRK-014).
- An accompanied-viewing flag and a safety note, with an organization able to require
  two-person attendance (TRK-007).

**Tracking sessions.** Build exactly what ADR-0003 and TRK-016 to TRK-042 describe:

- A session exists only for one authorized, scheduled, live task. Not creatable for a
  cancelled, completed or unconfirmed one, nor by a non-participant (TRK-016, TRK-017).
- **Affirmative per-session consent.** No implied, pre-ticked, bundled or inherited
  consent, and consent never carries between sessions (TRK-018). The record stores
  granting user, purpose, named recipients, grant time, expiry and capture mechanism.
- A hard expiry that self-terminates with no client action (TRK-020).
- **Authorization re-evaluated on every join and every message** against current task
  membership, current consent and current expiry, never against connection-time state
  (TRK-025).
- Unguessable room identifiers; enumeration, wildcard subscription and cross-organization
  subscription are impossible (TRK-026).
- Correct across horizontally scaled nodes: a client reconnecting to a different node
  gets the same authorization decisions (TRK-028). **Test this with two nodes.**
- Termination by all **seven** causes, each with its own test (TRK-022).
- Quality: every displayed position shows its age, a stale one is marked stale, a
  low-accuracy sample below threshold is rejected, ETA is a range with stated
  uncertainty and never a guarantee (TRK-031 to TRK-033).
- Degradation is a first-class path: when location is unavailable, denied, disabled or
  stale, fall back to manual status and say live location is unavailable (TRK-034).
- **No behavioural assessment of an assignee from location data** — speed, route
  adherence, productivity scoring. Not built, and data is not retained long enough to
  build it later (TRK-036).
- Raw samples hard-deleted 24 hours after closure by a job that records counts
  (TRK-037, TRK-038). No route history survives (TRK-039).
- Every access to a sample logged, and the access log outlives the samples (TRK-040).

### 4. Contact disclosure

- Supply-side contact details are not exposed in search results or listing pages by
  default, with the disclosure point configurable per market (LEAD-023).
- Disclosure is logged with recipient, listing and timestamp (LEAD-024).
- Detect contact details embedded in free text, including obfuscated forms, and apply the
  configured mask, warn or allow policy (LEAD-025).

## Tests

**Unit**: slot overlap in the property's zone across a daylight-saving transition; ETA
uncertainty; stale and low-accuracy classification; consent validity as a pure function.

**Integration**: assignee calendar double-booking prevented; status events append-only;
retention purge deletes samples and records counts; reassignment terminates the previous
assignee's session.

**End-to-end**: enquire, route, schedule, dispatch, consent, track, revoke mid-journey,
complete with manual status; a viewing never appears as a booking in any payload.

**Two-node**: run the realtime authorization tests against two application instances
sharing the broker. A tracking feature that works on one node is not implemented.

## Evidence to record

All ten INV-C items. Each termination cause gets a test proving **no delivery afterwards
by any channel**, including a replayed or late-arriving sample and a reconnect:

INV-C1 revocation · C2 expiry · C3 task completion or cancellation · C4 reassignment ·
C5 account or organization suspension · C6 non-participant cannot join or read, including
by guessing · C7 reconnect re-authorized against current state · C8 late or replayed
sample discarded · C9 purge on schedule with counts · C10 location in no log, trace,
analytics event, partner payload or moderator view.

Also **INV-D6**: no interface describes an accepted offer as a transfer of title.

## Do not

- Do not enable `FEATURE_LIVE_TRACKING` in any environment holding real personal data
  before the impact assessment is signed off. Build it, flag it off.
- Do not authorize once at connection.
- Do not retain a route, a path or a history of positions.
- Do not let a viewing or an enquiry appear as a booking anywhere, including in a field
  name.
- Do not add productivity metrics derived from location.

## Done when

`pnpm verify` passes, LEAD, TRK and the named MSG rows read `verified`, all ten INV-C
items are green with a recorded run, the two-node realtime tests pass, OpenAPI and
Postman regenerated and committed.
