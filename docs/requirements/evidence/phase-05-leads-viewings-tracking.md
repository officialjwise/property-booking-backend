# Phase 5 evidence: enquiries, offers, viewings and consented live tracking

Prompt: [`../../prompts/phase-05-leads-viewings-tracking.md`](../../prompts/phase-05-leads-viewings-tracking.md).
Requirements: LEAD-001 to LEAD-026, TRK-001 to TRK-042, MSG-001 to MSG-011, DAT-002.
Invariants: INV-C1 to INV-C10 (all new), and INV-D6 re-proven with offers in place.

## Read this first

### The offer-acceptance wording is a placeholder. It must not reach a real user unreviewed.

LEAD-018 needs counsel's wording for what accepting an offer means: subject to contract,
due diligence and legal completion, and never a transfer of title. No counsel was
available. The flow is built in full around a **clearly marked placeholder**:

- The wording is data, in `offer_acceptance_notices`, not code. The migration ships one
  version, `placeholder-2026-12`. It has `is_placeholder = true`, and its text opens with
  `[PLACEHOLDER WORDING: NOT REVIEWED BY COUNSEL. DO NOT SHOW TO A REAL USER.]`.
- `OFFER_ACCEPTANCE_NOTICE_VERSION` names the version in force. In production the
  environment schema refuses any version whose name begins `placeholder`. That includes
  the default, which applies when the variable is unset. Acceptance also refuses a
  placeholder at run time in production, as a second guard.
- Counsel's wording drops in without a code change. A platform administrator adds it
  with `POST /api/v1/admin/offer-acceptance-notices`, and the deployment then names the
  new version. Each accepted offer records the version it was accepted under
  (`offers_accepted_names_notice`), so a later change of wording never rewrites what
  someone accepted.

The dev server runs `NODE_ENV=development` and shows the placeholder. It holds
synthetic data only (`docs/operations/deployment.md`).

### Live tracking is built and proven, and off wherever real data is

`FEATURE_LIVE_TRACKING` defaults to `false`. `.env.example` and the test environment
turn it on. The environment schema refuses it in production until the data protection
impact assessment is signed off. Lifting that refusal is a deliberate code change to
`env.schema.ts`, not a setting. With the flag off, every tracking route answers
`403 FEATURE_DISABLED`. The expiry sweep and the purge of held positions keep running
regardless (see INV-C2 and INV-C9 below).

### What phase 5 does not close

- **LEAD-001 is `in-progress`.** Enquiries work for sale, long-term rent and commercial
  lease. The refusal of an enquiry about a short stay is coded, but no short stay can be
  published until phase 6 (the `short_stay_bookable` gate fails closed), so the refusal
  cannot yet be exercised. Phase 6 adds the test.
- **PROP-037 stays `in-progress`.** A confirmed viewing releases the precise address, and
  each release is logged. The other ground, a confirmed booking, is phase 6.
- **DAT-002 is `in-progress`.** Raw positions are purged on schedule by a recorded job.
  Old sign-in attempts and the address left on a dead closure notice still have no purge
  (phase 1's known gaps).
- **INV-D4 stays `in-progress`**, as phase 4 left it: partner feeds and bookings do not
  exist yet.
- **Nobody is notified by mail or SMS of a viewing or a message.** Messages and viewings
  are visible in the API. Notifications are phase 7.
- **INV-C10 is proven for every surface that exists.** There is no analytics pipeline and
  no partner feed yet. Phase 8 must prove the same for its partner payloads.

## What was built

Five vertical slices, each with its migration, contracts, use-cases, routes,
authorization in the use-case, and tests.

| Slice               | Module     | What a client can do                                                                                                                   |
| ------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Enquiries and leads | `leads`    | enquire about a published listing; see their own enquiries; the organization routes, assigns, works and reports on leads               |
| Conversations       | `leads`    | one conversation per lead, append-only messages, read markers, unread counts                                                           |
| Offers              | `leads`    | offer, counter, accept or reject, withdraw; offers lapse at their expiry; acceptance records the notice version                        |
| Contact disclosure  | `leads`    | reveal an agent's contact details where the market allows; contact details typed into messages are masked, warned or allowed by market |
| Viewings            | `viewings` | request or arrange a viewing, propose and confirm a time, assign attendees, record travel by hand, complete or cancel                  |
| Live tracking       | `tracking` | open a session for a live viewing, consent or refuse, revoke, send readings, read the newest position, follow it as a stream           |

**Migrations**, hand-written and new. No shipped migration was edited.

| Migration                             | Tables                                                                                                                                                                                                                                                          |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `1796330000000-LeadsAndConversations` | `lead_settings`, `leads`, `lead_events`, `enquiries`, `conversations`, `conversation_messages`, `conversation_read_markers`, `offer_acceptance_notices`, `offers`, `contact_disclosures`; `organization_notices_kind_valid` gains `lead_first_response_overdue` |
| `1796340000000-Viewings`              | `viewing_settings`, `viewings`, `viewing_assignments`, `viewing_travel_events`                                                                                                                                                                                  |
| `1796350000000-LiveTracking`          | `tracking_sessions`, `tracking_consents`, `tracking_samples`, `tracking_access_log`                                                                                                                                                                             |

Correctness that matters lives in the database:

- `viewing_assignments_no_overlap` is an exclusion constraint. One person never holds two
  current assignments whose time ranges overlap.
- `tracking_samples_guarded` is a trigger. It refuses a sample for a session that is not
  live, under a share lock on the session, so a sample and a termination never both
  commit.
- `leads_one_open_per_seeker_listing`, `viewings_one_open_per_lead` and
  `tracking_sessions_one_open_per_viewing` are unique indexes.
- The guard triggers make history append-only: messages, enquiries, lead events,
  travel events, contact disclosures, the notices and the tracking access log.
- An ended tracking session can never be resumed.

Fifteen of the eighteen tables carry an organization and are in the tenant-scoping lint
list and its proof (`tenant-scoping-tables.spec.ts`). The other three carry none:
`offer_acceptance_notices` is platform reference data, and samples and the access log
hang off a session.

**Contracts**, exported from `@officialjwise/property-booking-contracts`:

- `leads.ts`, `viewings.ts` and `tracking.ts` are new.
- The shared enums gain the notice kind `lead_first_response_overdue`, and audit actions
  for leads, offers, contact disclosure, viewings and tracking. `LeadEventType`, in
  `leads.ts`, includes `unassigned`.
- New error codes: `ENQUIRY_REQUIRED`, `LEAD_STATE_INVALID`, `OFFER_STATE_INVALID`,
  `CONTACT_DISCLOSURE_NOT_PERMITTED`, `ASSIGNEE_NOT_ELIGIBLE` (with `unmetConditions`),
  `VIEWING_STATE_INVALID` and `ATTENDEE_UNAVAILABLE`.

**Transport**: ADR-0009 (Accepted). Server-sent events from a plain `GET`, woken by
Postgres `NOTIFY` carrying ids only. Every event is decided again from the database.

## INV-C: live location stops dead

Each termination cause has a test that proves nothing is delivered afterwards, by any
channel. The proof is one helper, `expectNothingAfter` in
`test/integration/tracking.spec.ts`, run after each cause. It checks every way a
position could still get out:

1. The session row is terminated, with that cause.
2. The stream that was open is sent `terminated` with the cause, closes, and receives no
   further position.
3. A late reading through the API is refused (`410 TRACKING_SESSION_TERMINATED`).
4. A reading written straight to `tracking_samples` is refused by the database trigger,
   as a delayed or replayed one would be.
5. A read shows `available: false, reason: ended`, with no position.
6. A reconnect is sent `terminated` alone, and closes.
7. The ending is audited exactly once, by cause, with no position in the record.

| Item    | Cause                                  | Tests                                                                                                                                                                                                                                            |
| ------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| INV-C1  | consent revoked                        | "INV-C1" (ends in the revoking transaction; the database refuses to un-revoke or resume); two nodes; the HTTP journey revokes mid-journey                                                                                                        |
| INV-C2  | expiry                                 | "INV-C2" (the sweep ends it, with no client action); "switching live tracking off" (the sweep still ends it with the flag off)                                                                                                                   |
| INV-C3  | task completed or cancelled            | three tests: completed, cancelled, moved to a new time                                                                                                                                                                                           |
| INV-C4  | reassignment                           | "INV-C4" (the previous attendee's session ends; the new one starts with no consent; the previous attendee gets not found by read, stream and list); "leaving the organization" (the same from a removal's commit, before its event is delivered) |
| INV-C5  | account or organization suspension     | three tests: the attendee's account suspended, the organization suspended, a recipient's account closed. Each ends the session in the same commit                                                                                                |
| INV-C6  | a non-participant, even holding the id | a stranger, a colleague and a moderator holding the id, and a guessed id: not found on all eight operations; `engagement-authorization.e2e-spec.ts`; refused on both nodes                                                                       |
| INV-C7  | reconnect re-authorized                | "INV-C7" (a recipient taken off the viewing has the open stream closed with `not_recipient`, and a reconnect is refused); every termination test reconnects; reconnects to either node                                                           |
| INV-C8  | late or replayed sample                | "INV-C8" (replayed, out-of-order and stale readings are discarded; an inaccurate one is refused); every termination test sends a late one, through the API and straight to the table; `410` on the other node                                    |
| INV-C9  | purge on schedule, counted             | "INV-C9" (kept a minute before the 24 hours, gone a minute after; counted on the session, in `job_runs` and in the audit log; the access log kept); "switching live tracking off" (the purge still runs)                                         |
| INV-C10 | location in no log or other surface    | "INV-C10" (after the purge, every public table is scanned for the coordinates: none); two nodes logging at `trace` level write no coordinate; `redaction.spec.ts`; a moderator is told the session does not exist                                |

**INV-D6.** `test/e2e/engagement-journey.e2e-spec.ts` reads every payload of the journey,
and the OpenAPI document, for transfer-of-title language: none. An accepted offer is an
offer accepted under a named notice, never a sale. `test/unit/inv-d6-title-language.spec.ts`
still reads the contracts package.

**Latency.** Nothing is delivered after the commit that ends a session, because every
delivery is decided again in its own transaction, after reading the session. A stream is
told at the commit, by `NOTIFY`, which Postgres delivers only at commit. If a
notification is missed, the stream is told by the heartbeat, every
`TRACKING_SWEEP_SECONDS` (15 by default) at worst. The two-node test asserts under 3 s
across processes.

**A bug found and fixed while proving INV-C9.** The expiry sweep and the purge used to
return early while `FEATURE_LIVE_TRACKING` was off. Switching tracking off would then
have kept positions past their retention, and kept sessions open past their expiry. Both
jobs now run regardless of the flag. "Switching live tracking off" fails against the old
code.

**A window found and closed while proving ORG-012.** A member's removal reaches leads and
viewings through the outbox, which a worker delivers within about 2 s. During that
window a removed second attendee was still on the viewing, and could be shown a position.
Live tracking now counts an attendee only while they are an active member
(`ViewingDirectory.task`). So from the removal's commit, a removed member is shown
nothing, and what they send is refused. The test sends a position before delivering the
outbox. Without the membership check the removed member's stream stays open and the test
fails.

## Concurrency: an attendee's calendar (TRK-008)

`test/integration/viewings.spec.ts`, "never books an attendee into two viewings at once,
however the requests interleave":

- Six people ask to see the house at the same hour.
- All six assignments of the same agent run at once, each in its own transaction:
  exactly one succeeds, and five are refused `ATTENDEE_UNAVAILABLE`.
- Exactly one current assignment row exists for the agent.
- An overlapping assignment inserted straight into the table is refused by
  `viewing_assignments_no_overlap` (`23P01`). The database is the guarantee, not the
  use-case.
- Cancelling the viewing that won frees the calendar for another. The history keeps both
  assignments.

**A deadlock this test found.** Under load, with another test run on the same machine,
this test failed once with a raw `40P01` where it expected `ATTENDEE_UNAVAILABLE`. Two
transactions had inserted clashing rows at the same instant, and each found the other's
uncommitted row in the exclusion constraint and waited on it. The engine broke the tie by
aborting one. Nothing was double-booked, and the constraint held. But the request that
lost reported a deadlock, when it should have been refused as a clash or, had the winner
rolled back, succeeded.

The three paths that write calendars (proposing a viewing on a lead, proposing a new
time, and assigning) now run in `runWithConflictRetry`, which runs an aborted
transaction again. The aborted one then meets the winner's row and gets
`ATTENDEE_UNAVAILABLE`. The test is unchanged,
and still demands exactly one success and five `ATTENDEE_UNAVAILABLE`.
`src/common/database/transaction.spec.ts` pins the retry: it retries only `40P01` and
`40001`, at the isolation asked for, and gives up with the engine's own error.

**Closed on 2026-12-18.** Giving up with the engine's own error was the defect. Main's CI
met it again at `24f94e7`, when the retry's five attempts ran out. A calendar write that
loses every attempt is now refused `ATTENDEE_UNAVAILABLE`, and a test forces that with a
real deadlock on each attempt: `lost-race-refusals.md`.

This is a person's calendar, not inventory. INV-A, inventory never double-sold, is
phase 6.

## Two nodes (TRK-028)

`test/realtime/live-tracking.realtime-spec.ts` starts the built `dist/main.js` twice,
as separate processes sharing the test database, and runs both at `LOG_LEVEL=trace`:

- A position sent to node A reaches a stream held on node B within 3 s. The 15 s
  heartbeat is far longer, so it came by notification.
- A stranger is refused the stream on both nodes, as if it did not exist.
- Revoking on node A closes node B's stream within 3 s. A late sample to node B is
  refused `410`. A reconnect to either node is told the session ended, and nothing more
  arrived.
- Neither node wrote a coordinate to its output, though both logged the sample requests.

CI runs this in the Tests job against the built artifact (pull request #19).

## Migrations on a fresh and a populated database

- **Fresh.** Every test run drops the test schema and applies all migrations from the
  first.
- **Populated.** A copy of the development database (19 accounts, 3 organizations,
  3 memberships, 50 audit events, 5 outbox events) was given 3 organization notices of
  existing kinds. The 3 migrations were applied to it.
  - Every count was unchanged afterwards.
  - The 18 tables exist.
  - The re-added `organization_notices_kind_valid` validated against the existing
    notices.
  - The placeholder notice is present.

  The copy was then dropped.

## Changes to earlier phases' code

| Change                                                                                                                                                      | Why                                                                                       | Tests                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `AccountStatusHooks` (identity), fired inside `AccountStatusChanger` and `CloseAccountUseCase`                                                              | INV-C5: tracking ends sessions in the commit that suspends or closes an account           | `tracking.spec.ts` (INV-C5)                             |
| `AccountDirectory.activeAmong`                                                                                                                              | each delivery decision re-reads whether its people are active                             | `tracking.spec.ts`                                      |
| `ListingFacts` gains `title`, `contentVersion`, `agentUserId`; `ListingDirectory.titlesOf`                                                                  | LEAD-003, the revision an enquiry was about; naming a listing in a lead or a conversation | `leads.spec.ts`                                         |
| `OrganizationStanding.displayName`; `activeMembersOf`; `activeMembersAmong`; `MemberRemovedPayload` exported                                                | assignee eligibility; ORG-012's consumers; tracking's membership check                    | `leads.spec.ts`, `viewings.spec.ts`, `tracking.spec.ts` |
| `SystemTask` gains `participant-access` and `live-tracking`                                                                                                 | a non-member party reaching an organization's row by its id (ADR-0008)                    | `tenant-scoping-tables.spec.ts`                         |
| 15 tables in `eslint-rules/organization-owned-entities.json` and the scoping proof                                                                          | ADR-0008                                                                                  | `tenant-scoping-tables.spec.ts`                         |
| `AllExceptionsFilter` maps `viewing_assignments_no_overlap` to `ATTENDEE_UNAVAILABLE`, and `tracking_samples_session_live` to `TRACKING_SESSION_TERMINATED` | the backstop if either database refusal ever reaches the edge unmapped                    | `viewings.spec.ts`, `tracking.spec.ts`                  |
| `createApp` split into `APP_OPTIONS` and `configureApp`                                                                                                     | e2e tests that move the clock assemble the app exactly as production does                 | `engagement-journey.e2e-spec.ts`                        |
| `truncateAll` keeps the migration-seeded acceptance notice                                                                                                  | it is reference data, as in a deployment                                                  | every suite                                             |
| The test environment sets `FEATURE_LIVE_TRACKING=true` and the placeholder notice version                                                                   | tests exercise tracking end to end, whatever a developer's `.env` says                    | every suite                                             |
| Phase 1's public allowlist gains `GET /offer-acceptance-notice`                                                                                             | the wording is read before signing in, like the other legal notices                       | `identity-authorization.e2e-spec.ts`                    |
| Phase 2's cross-organization test leaves phase 5's organization routes to `engagement-authorization.e2e-spec.ts`                                            | that spec covers every phase 5 identifier route, and fails if one lacks a case            | `engagement-authorization.e2e-spec.ts`                  |
| `@types/pg` (dev dependency)                                                                                                                                | the broker's listening connection                                                         | the realtime tests                                      |
| `runWithConflictRetry` beside `runSerializableWithRetry`; viewings' three calendar-writing paths use it                                                     | a deadlock between two clashing inserts reached the requester as `40P01` (TRK-008)        | `viewings.spec.ts`, `transaction.spec.ts`               |

No earlier assertion was loosened. The environment-schema tests gained three production
refusals and kept every earlier one.

## Decisions a human might have made differently

1. **The offer wording is a placeholder**, refused in production (see the top of this
   file).
2. **Offers are taken on sale and commercial lease only.** The prompt's "long lease" is
   read as commercial lease. Residential rent takes enquiries only.
3. **A person may hold more than one open offer on a listing.** Nothing stops it, so a
   repeated `POST /offers` makes a second offer. Offers move no money and reserve
   nothing, so CLAUDE.md's `Idempotency-Key` rule does not reach them, and no phase 5
   route takes one. A product decision for one open offer per person per listing would
   be a partial unique index.
4. **LEAD-002: email is the only verification route.** No phone verification exists.
5. **TRK-005: times are evaluated on the property's clock.** The API returns the
   property's local time, its zone and the instant. Showing each party their own zone is
   the client's job.
6. **When a member leaves an organization:**
   - Each open lead loses its assignee, with an `unassigned` history event. An assigned
     lead returns to `new`.
   - A viewing not yet agreed loses its attendees and waits for someone new.
   - An agreed viewing they were to attend is cancelled as `agent_unavailable`, for the
     person to ask again. Leaving it agreed with nobody responsible is not an option: the
     database refuses it (`viewings_confirmed_has_assignee`).
   - No notice goes to the organization's administrators.
   - Leads and viewings change at the next outbox delivery. Live tracking acts from the
     removal's commit.
7. **A recipient must be named by the sharer and still on the viewing.** Someone taken off
   the viewing stops seeing the position, even though the consent that named them stands
   for the others. Their stream closes with `not_recipient`.
8. **A session asked for but never consented to expires at the viewing's end plus grace.**
9. **A stale position is shown, marked stale, with its age, and with no arrival
   estimate.** The estimate is given only while the viewing is confirmed or the attendee
   is en route, and always as a range with its uncertainty stated.
10. **The access log records disclosures only.** A read that showed no position is not
    logged as a disclosure.
11. **A reading answers `201` with an outcome**, `recorded` or `discarded` with a reason.
    A replayed or out-of-order reading is not an error to the sender.
12. **Refusal and revocation are nouns**: `POST …/refusals` and `POST …/revocations`.
13. **A declined session sends `terminated` with a `null` cause.** It never started, so
    none of the seven causes applies.
14. **The decision is never cached** (ADR-0009). ADR-0003 allowed caching it until
    termination.
15. **The jobs run with the flag off** (see INV-C9 above).
16. **Lifting the production refusal of live tracking needs a code change**, not a
    setting. An assessment signed off is a reviewed event; a variable flipped is not.

## Requirement text reconstructed (†)

`SRS-PMTP-001` is not in this repository. Where the phase prompt names a requirement
without stating it, or does not name it at all, the text below was reconstructed from
the prompt, ADR-0003 and `docs/requirements/srs-reference.md`. Each row is marked † in
the matrix and traces to nothing checkable until the SRS is.

| ID       | Reconstructed text                                                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| LEAD-001 | A signed-in person enquires about a published listing for sale, long-term rent or commercial lease; a short stay is booked, never enquired about |
| LEAD-006 | The organization sees its leads, newest first, by status                                                                                         |
| LEAD-008 | Every change to a lead is kept in an append-only history that only the organization reads                                                        |
| LEAD-013 | Lead statistics for a period: counts by status and channel, and first-response performance, naming nobody                                        |
| LEAD-016 | The other side accepts or rejects an open offer; its maker may withdraw it; unanswered, it lapses at its expiry                                  |
| LEAD-020 | An offer follows an enquiry about the listing, and joins that person's lead                                                                      |
| LEAD-021 | Each side lists its offers: the person their own; the organization those on listings it handles and on property it owns                          |
| LEAD-026 | A person sees their own enquiries and whether each is still open, and nothing of how the organization works them                                 |
| TRK-001  | A person who has enquired asks for a viewing at a time on the property's clock                                                                   |
| TRK-003  | The organization arranges a viewing from a lead                                                                                                  |
| TRK-006  | A suggested time is confirmed by the side that did not suggest it                                                                                |
| TRK-008  | An attendee is never in two viewings at once                                                                                                     |
| TRK-011  | The attendee reports the journey as travel statuses, in order                                                                                    |
| TRK-019  | A position reaches only the recipients its sharer named, and only while they remain on the viewing                                               |
| TRK-021  | The sharer may revoke consent at any time, with immediate effect                                                                                 |
| TRK-023  | An ended session never resumes; sharing again needs a new session and new consent                                                                |
| TRK-024  | A recipient follows the position as it changes, without asking again                                                                             |
| TRK-027  | Only the newest position is shown: no trail, history or route is served                                                                          |
| TRK-029  | The live channel is authenticated like any other request, with the token in a header, never in a URL                                             |
| TRK-030  | No precise coordinate in a log or a trace                                                                                                        |
| TRK-035  | The person sharing can always see that sharing is on, who receives it, and when it ends                                                          |
| TRK-041  | What survives a session holds no location: that it existed, its viewing, its people, its consent, and how and when it ended                      |
| TRK-042  | Live tracking is behind `FEATURE_LIVE_TRACKING`, off by default, and refused in production until the impact assessment is signed off             |
| MSG-001  | One conversation per lead, between the person and the organization; nobody else reads it                                                         |
| MSG-002  | Each side lists its conversations, each with its own unread count                                                                                |
| MSG-003  | A sent message is never edited or deleted                                                                                                        |
| MSG-004  | Messages read oldest first                                                                                                                       |
| MSG-005  | Each side marks how far it has read                                                                                                              |
| MSG-006  | The organization's first reply is the lead's first response                                                                                      |
| MSG-007  | Messages are plain text, 1 to 2,000 characters, with contact details treated by the market's policy                                              |
| MSG-008  | Either side writes: the person, or a member of the organization who may work the lead                                                            |
| MSG-009  | A conversation opens with the enquiry, the enquiry's message its first                                                                           |
| MSG-010  | A conversation stays with its lead and is never deleted                                                                                          |
| MSG-011  | Conversation and message lists are cursor-paginated with a capped page size                                                                      |

## Traceability

| Family | Rows | `verified` | `in-progress`         | † rows |
| ------ | ---- | ---------- | --------------------- | ------ |
| LEAD   | 26   | 25         | 1 (LEAD-001, phase 6) | 8      |
| TRK    | 42   | 42         | 0                     | 15     |
| MSG    | 11   | 11         | 0                     | 11     |
| INV-C  | 10   | 10         | 0                     | 0      |

DAT-002 is `in-progress` (see above). ORG-012 is `verified`. INV-D6 is `verified`, with
phase 5's tests added.

## Recorded runs

`pnpm verify` on 2026-12-03 exited `0`, its exit code read directly, not through a pipe.
It ran on this commit after it was rebased onto `main` at `ae24d3d`, which carries the
profile photos (#20) and the property galleries (#21), in a clean git worktree with no
untracked files. It ran format, lint, typecheck, build and the four suites:

| Suite       | Files | Tests |
| ----------- | ----: | ----: |
| unit        |    48 |  1447 |
| integration |    32 |   656 |
| e2e         |    23 |   252 |
| realtime    |     2 |     6 |

The same run before the rebase, without #20 and #21, also exited `0` with 1424, 636, 223
and 6 tests.

CI's first run on the pull request passed all 656 integration tests and still failed,
correctly, on one unhandled rejection. The INV-C4 test asked three routes for the
reassigned session at once and awaited them in turn. On CI's timing the stream route
refused while the first was still being awaited, so its refusal sat unobserved. The test
now asks each route only after the last has answered. It makes the same three assertions,
and `tracking.spec.ts` passes 20 of 20 locally with the change.

That run used its own test database, `TEST_DATABASE_URL` pointing at
`pmtp_phase5_test`. Another session on the same machine was running its own suites at the
same time, and an earlier run had shared `pmtp_test` with it. Every suite rebuilds its
database from the migrations when it starts, so one run dropped the other's schema
mid-run, and 60 tests failed with `relation "users" does not exist`. Nothing in the code
was at fault. The run before that one found the TRK-008 deadlock described above, and
the fix landed before the green run.
