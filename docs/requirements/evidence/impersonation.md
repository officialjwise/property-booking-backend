# Evidence: viewing the site as a user

ADM-025, ADM-026 and ADM-027, built on 2026-12-18 as the fifth of six pull requests for the
super-administrator controls. The one before it is
[`support-and-warnings.md`](support-and-warnings.md): support cases, which this needs.

The product owner called this "the riskiest thing in the list", set five conditions on it,
and asked that it be left out if any could not be met cleanly. Each is met, and each has a
test that fails without it (the mutation runs, below).

## The conditions, and where each is held

| The condition                                                    | Held by                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Never against another staff account                              | Starting refuses a requester who holds any platform role (`403`). Every request checks again that the person viewed holds none, so a role granted afterwards ends it.                                                                                                                                                                                       |
| Time-limited                                                     | 1 to 30 minutes, 15 by default. The database refuses more (`support_impersonations_time_limited`). The token expires with it, and every request reads the expiry again.                                                                                                                                                                                     |
| Every request audited as impersonation, not as the user          | One `impersonation.request` row per request, before the handler runs: `actor_type` `support`, the member of staff as actor and as `impersonator_id`, the person viewed as target, the method and the route's pattern (never the URL, its query or its body), and `refused` when it was. Public routes included. Nothing is written under the person's name. |
| Never moves money, grants consent, or changes credentials or 2FA | **The token only reads.** Every method but `GET` and `HEAD` is refused `403 IMPERSONATION_READ_ONLY`, on every route, public ones included, before the handler runs. Behind it, the policies that already refused impersonation (`isNotImpersonated`) still do. One read moved money, and is closed: see "A read that wrote", below.                        |
| The response says plainly that it is impersonated                | Every response to the token carries `X-Impersonation-Id` and `X-Impersonation-Expires-At`, refusals included, and CORS exposes both to the browser. The token itself is typed `impersonation`, never `access`.                                                                                                                                              |

## ADM-025: an open case, a reason, consent, a time limit, an audit

- **An open case.** `POST /support-cases/{caseId}/impersonations` starts it, on a case that is
  not resolved. Resolving the case ends every impersonation under it at its next request.
- **A stated reason.** 3 to 500 characters, kept on the row
  (`support_impersonations_reason_length`) and in the audit row that records the start.
- **The user's recorded consent.** The requester gives it on their own case, in person:
  `POST /support-cases/{caseId}/impersonation-consent`, withdrawn by `DELETE`, read by
  `GET`. One consent is in force per case (`support_impersonation_consents_one_live`), and
  the database keeps it to the case's requester (`support_impersonation_consents_requester`).
  Withdrawing it ends every impersonation under it at the next request, and nothing starts
  again until it is given again. **Consent is asked for always**, which is the stricter
  reading of "where the law requires it": the specification names no jurisdiction where it
  is not, and an exception would need one.
- **Time-limited.** As above.
- **Audited.** The start (`impersonation.started`, with the reason and the case), each
  request (`impersonation.request`), the end (`impersonation.ended`), and each consent
  given or withdrawn (`impersonation.consent_granted`, `impersonation.consent_withdrawn`).

**Who starts it.** An administrator or a support agent, in person, with a step-up no more
than five minutes old (`STEP_UP_ACTIONS` and `@RequireStepUp`, both), and never on a case
they opened. A moderator, a verification officer, a finance operator or an analyst cannot.
**Who ends it.** `DELETE /impersonations/{id}`: whoever started it, or an administrator.
Ending it twice changes nothing.

## How it stops dead

Nothing about an impersonation is cached. Every request made with the token resolves it
again from the database, and it is refused `401` the moment any of these is true:

| It ends when                                     | Checked by                                                             |
| ------------------------------------------------ | ---------------------------------------------------------------------- |
| its time runs out                                | the token's expiry, the resolver, and the check after it               |
| whoever started it, or an administrator, ends it | the resolver: `ended_at`                                               |
| the requester withdraws consent                  | the resolver: the consent's `withdrawn_at`                             |
| the case is resolved                             | the resolver: the case's state                                         |
| the staff member's own session ends              | the session must be active, unexpired and at `aal2`                    |
| the staff member loses the role, or is suspended | the staff member must be active, and an administrator or support agent |
| the requester is suspended or closed             | the person viewed must be active                                       |
| the requester becomes a member of staff          | the person viewed must hold no platform role                           |

Each row has its own test except the staff member's suspension, which is the same
statement as the role's. A path that matches no route is answered `404` before any guard
runs, so nothing ran and nothing is audited.

The resolver is the support module's, registered with identity's `ImpersonationGrounds`, so
identity never reads support's tables and the modules do not depend on each other.

**The live channel never takes it.** The WebSocket opens through `LiveSessions`, which reads
access tokens alone; an impersonation token is refused there. Live tracking was already
closed to impersonation in phase 5 (INV-C10).

## ADM-026: what it never does

| ADM-026 names                 | Why it cannot                                                                                                                                                                                               |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| changing credentials or MFA   | read-only: `PUT /me/password`, `POST /me/mfa-factors`, `POST /me/mfa-recovery-codes` and `DELETE /me` are each refused in the test                                                                          |
| initiating a payment          | read-only: every payment starts with a `POST`                                                                                                                                                               |
| approving a payout            | read-only, and the subject built for the token holds no staff role                                                                                                                                          |
| viewing verification evidence | `verification_evidence.list` and `verification_evidence.access` refuse impersonation; payout details too (`payout_beneficiary.read`)                                                                        |
| viewing precise location      | live tracking refuses it (phase 5); a property's record, which carries its address and coordinates, refuses it (`property.read`, `property.list`); the precise address of a listing is released by a `POST` |

Staff who need a property's record read it in their own right: administrators and support
agents read any organization's stock. Viewing the site as a host shows the listings, which
carry only the approximate area, and not the property behind them.

## ADM-027: the person is told

When an impersonation starts, the person is told in the app (a `security` notification with
`notice: impersonation_started`, the case, the impersonation and its expiry) and by email at
their own address ("Our support team is viewing your account"), which says the member of
staff can only look.

**The fraud-investigation exception is not built.** ADM-027 allows the notice to be withheld
in a fraud investigation an administrator approves. Nothing here approves one, so the person
is always told. Building it needs the product owner to say who approves, how it is
recorded, and when the person is told afterwards; until then ADM-027 is `in-progress`.

## A read that wrote

Read-only stops every method that writes, but a `GET` with a side effect would pass it.
Every read use-case was checked for a write. One had one: a search that serves a promoted
result records an impression, and the database charges it to the campaign's budget
(ADS-014). Viewing the site as someone would have spent an advertiser's money.
`AdDelivery.servesTo` now serves no campaign to an impersonated request, so nothing is
recorded or charged; a click is a `POST`, and refused anyway.

## Held by the database

- `support_cases_id_requester_key`: a case and its requester, for the two foreign keys
  below.
- `support_impersonation_consents_requester`: a consent is the case's requester's.
- `support_impersonation_consents_one_live`: one consent in force per case.
- `support_impersonation_consents_withdrawn`: never withdrawn before it was given.
- `support_impersonations_requester`: an impersonation is of the case's requester.
- `support_impersonations_consent`: under a consent given on the same case.
- `support_impersonations_not_own`: never of oneself.
- `support_impersonations_reason_length`: a reason of 3 to 500 characters.
- `support_impersonations_time_limited`: ends after it starts, within 30 minutes.
- `support_impersonations_ended`: an early end records who and when, both or neither.

Every foreign key has an index. The migration adds two tables and one unique constraint on
an existing table; it rewrites nothing.

## Races

- **Consent given twice at once** gives one consent: the use-case locks the case, and the
  partial unique index is behind it.
- **A start racing a withdrawal**, six rounds: either the withdrawal came first and the start
  is refused `409`, or it came second and the impersonation no longer resolves. Never an
  impersonation standing on a withdrawn consent.

## Tests

- `test/e2e/impersonation.e2e-spec.ts`: 14 tests, every condition above over HTTP.
- `test/integration/impersonation.spec.ts`: 4 tests, the constraints and the races.
- `test/integration/advertising.spec.ts`: a search under impersonation serves and charges
  nothing, and the same viewer as themselves is served and counted.
- Unit: the token's claims and reader (`tokens.spec.ts`), the consent, start and end
  policies (`support.policies.spec.ts`), ADM-026's refusals (`payout.policies.spec.ts`,
  `verification.policies.spec.ts`, `catalogue.policies.spec.ts`).

## Mutation runs

Each check was removed in turn, and the test meant to catch it run against the change. A
run that fails is a check the tests hold.

| Removed                                                     | Run                                   | Result                                                                                                                                          |
| ----------------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| the read-only refusal in the guard                          | e2e, "changes nothing"                | caught: the first write's code is the policy's `FORBIDDEN`, not `IMPERSONATION_READ_ONLY`                                                       |
| the audit row of each request                               | e2e, "audits every read"              | caught                                                                                                                                          |
| the `X-Impersonation-Id` header                             | e2e, "starts only with"               | caught                                                                                                                                          |
| entering impersonation on a public route                    | e2e, "changes nothing"                | caught: a sign-in sent with the token ran as anonymous                                                                                          |
| the staff session must be active                            | e2e, "own session ends"               | caught                                                                                                                                          |
| the staff member must hold the role                         | e2e, "loses the role"                 | caught                                                                                                                                          |
| the person viewed must hold no staff role                   | e2e, "becomes a member of staff"      | caught                                                                                                                                          |
| the person viewed must be active                            | e2e, "account is suspended"           | caught                                                                                                                                          |
| the consent must be in force                                | e2e, "withdraws their consent"        | caught                                                                                                                                          |
| the case must be open                                       | e2e, "case is resolved"               | caught                                                                                                                                          |
| the impersonation must not be ended                         | e2e, "whoever started it ends it"     | caught                                                                                                                                          |
| the expiry in the resolver and in the check after it        | e2e, "time runs out"                  | **survives**: the token's own expiry, read from the same clock, still ends it                                                                   |
| all three: the resolver, the check, and the token's expiry  | e2e, "time runs out"                  | caught: with all three gone, it reads on after its 30 minutes                                                                                   |
| refusing to start as a member of staff                      | e2e, "is support staff’s alone"       | caught                                                                                                                                          |
| refusing to start without consent                           | e2e, "starts only with"               | caught as a `500`, not the `409`: the start then fails on the missing consent, and the database requires one (`support_impersonations_consent`) |
| the notice to the person                                    | e2e, "starts only with"               | caught: no email                                                                                                                                |
| the step-up, in both places it is held                      | e2e, "is support staff’s alone"       | caught: a stale session started one (`201`)                                                                                                     |
| ending by the starter or an administrator only              | e2e, "is ended by whoever"            | caught                                                                                                                                          |
| `isNotImpersonated` on the evidence list                    | e2e, "ADM-026"                        | caught                                                                                                                                          |
| the access-token reader's refusal of the impersonation type | e2e, "live channel"                   | **survives**: `LiveSessions` still refuses it, because the token names no session                                                               |
| the same                                                    | unit, `tokens.spec.ts`                | caught                                                                                                                                          |
| `servesTo`'s refusal of an impersonated request             | integration, "support views the site" | caught: a campaign was served and counted                                                                                                       |
| the property record's refusal                               | e2e, "ADM-026"                        | caught: the record was read (`200`)                                                                                                             |
| the same                                                    | unit, `catalogue.policies.spec.ts`    | caught                                                                                                                                          |
| `support_impersonations_time_limited`                       | integration                           | caught                                                                                                                                          |
| `support_impersonation_consents_one_live` made non-unique   | integration                           | caught                                                                                                                                          |
| `support_impersonations_not_own`                            | integration                           | caught                                                                                                                                          |

Five runs were first made with an empty replacement, which the script misread as a shifted
column, so vitest never started; they were run again with a blank line. The first run of
the expiry mutation left its query parameter unused, so Postgres refused the statement and
the test failed on a `500`; it was run again with the parameter kept. Neither counts as
evidence; the table holds the second runs.

## Not built, and open

- **A request's outcome is not in its audit row.** The row is written before the handler
  runs, so the trail holds every attempt, including those that fail. `refused` marks a
  write the read-only rule refused. A read a policy refuses afterwards, such as
  verification evidence, is recorded as made, without its outcome.

- **ADM-027's fraud-investigation exception**, as above.
- **Consent where the law does not require it.** Asked for always.
- **What the person's own pages show to support.** Viewing as someone reads what they read,
  their sign-in history and its addresses included (`GET /me/sessions`). ADM-026 does not
  name it, so it is shown; the product owner may want it withheld.
- **A list of past impersonations** for staff, or for the person viewed. The audit trail
  holds every one (`GET /admin/audit-events`), and the person is told of each; a dedicated
  list is not built.
