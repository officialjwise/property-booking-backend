# Phase 1 evidence: identity, sessions and access control

Recorded runs for the traceability matrix's `verified` rows, as the testing strategy
requires: the command, where it ran, and what it printed. A row is `verified` only if the
test named against it appears here as passing.

## Slice 1: accounts, sessions and access control

**Command:** `pnpm verify` (format, lint, types, build, unit, integration, end-to-end).
**Where:** branch `feat/identity-access` on `81ad6b8`, macOS, Node 22.17.0, PostgreSQL 16.4
(`postgis/postgis:16-3.4`), Redis 7. **Result:** exit 0.

| Suite       | Files | Tests | Duration |
| ----------- | ----- | ----- | -------- |
| unit        | 16    | 220   | 1.9s     |
| integration | 9     | 118   | 20.5s    |
| end-to-end  | 5     | 49    | 13.9s    |

The integration and end-to-end suites were then run three more times in a row to look
for flakiness in the concurrency and timing tests: 118 and 49 passed on every run.

### Per file

```
unit         src/modules/authorization/domain/evaluate.spec.ts              42
unit         src/modules/authorization/domain/organization-scope.spec.ts     5
unit         src/modules/identity/domain/password-policy.spec.ts            15
unit         src/modules/identity/domain/login-throttle.spec.ts             18
unit         src/modules/identity/domain/tokens.spec.ts                     24
unit         src/modules/identity/domain/account.spec.ts                    23
unit         src/modules/identity/infrastructure/password-hashers.spec.ts   13
unit         src/modules/identity/application/sessions/access-token.service.spec.ts  5
unit         src/common/pagination/cursor.spec.ts                            7
unit         src/common/logging/redaction.spec.ts                            6
unit         (phase 0: money, branded, env schema, app error, clock, idempotency digest)  62
integration  test/integration/identity-sessions.spec.ts                     19
integration  test/integration/identity-lockout.spec.ts                       9
integration  test/integration/identity-registration.spec.ts                17
integration  test/integration/identity-schema.spec.ts                      13
integration  test/integration/tenant-scoping.spec.ts                       14
integration  (phase 0: idempotency, outbox, audit, migrations)              46
e2e          test/e2e/identity-authorization.e2e-spec.ts                   14
e2e          test/e2e/identity-uniform-failure.e2e-spec.ts                  2
e2e          test/e2e/identity-journey.e2e-spec.ts                          8
e2e          test/e2e/api-contract.e2e-spec.ts                             12
e2e          test/e2e/health.e2e-spec.ts                                   13
```

### Phase exit evidence

The phase prompt names four things that must be green before phase 2 starts.

| Evidence                                                  | Test                                                                                                                                                                                                                                                                                                                      | Status                               |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Uniform authentication failure, on body and on timing     | `e2e/identity-uniform-failure.e2e-spec.ts` (identical body; medians within 1.5x), `integration/identity-registration.spec.ts` (one hash verification per failure, same cost)                                                                                                                                              | passing                              |
| Refresh reuse detection                                   | `integration/identity-sessions.spec.ts` (refresh rotation, concurrent use, audit, notice), `e2e/identity-journey.e2e-spec.ts`                                                                                                                                                                                             | passing                              |
| A negative authorization test on every route of the phase | `e2e/identity-authorization.e2e-spec.ts`: every operation in the OpenAPI document is either allowlisted public or refuses no session, a forged, an unsigned, an expired and a revoked token; identifier routes refuse another user, another organization's administrator and the owner's own organization's administrator | passing for every route of the phase |
| Audit events for authentication                           | login success and failure, `integration/identity-lockout.spec.ts`; token reuse, `identity-sessions.spec.ts`; consent grant, `identity-registration.spec.ts`; MFA changes, `identity-mfa.spec.ts` (slice 3); consent withdrawal, `identity-consent.spec.ts` (slice 4)                                                      | passing                              |

## Slice 2: password reset, password change and step-up

**Command:** `pnpm verify`. **Where:** as slice 1, on `0cad191`. **Result:** exit 0.

| Suite       | Files | Tests | Duration |
| ----------- | ----- | ----- | -------- |
| unit        | 16    | 253   | 1.5s     |
| integration | 10    | 133   | 21.6s    |
| end-to-end  | 6     | 54    | 14.7s    |

New in this slice:

```
integration  test/integration/identity-credentials.spec.ts                 15
e2e          test/e2e/identity-credentials.e2e-spec.ts                       5
unit         src/modules/authorization/domain/evaluate.spec.ts      42 -> 75
```

| Evidence                                                   | Test                                                                                                                                                                         |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A password reset does not lift a sign-in lock (ACC-016)    | `identity-credentials.spec.ts`: does not lift a sign-in lock                                                                                                                 |
| A credential change ends the other sessions (ACC-017)      | `identity-credentials.spec.ts`, `identity-credentials.e2e-spec.ts`                                                                                                           |
| Step-up required on each operation that needs it (ACC-029) | `identity-credentials.e2e-spec.ts`: refuses each with STEP_UP_REQUIRED, then allows it after a step-up; the use-case check without the guard, `identity-credentials.spec.ts` |
| Re-authentication cannot become a password oracle          | `identity-credentials.spec.ts`: failures lock sign-in too                                                                                                                    |
| Reset answered identically for every address (ACC-031)     | `identity-credentials.spec.ts`, `identity-credentials.e2e-spec.ts`                                                                                                           |
| Negative authorization on the new routes (NFR-026)         | `identity-authorization.e2e-spec.ts` route inventory: `PUT /me/password`, `POST /me/step-ups` refuse every bad credential; the two reset routes are allowlisted public       |

## Slice 3: two-step verification and staff actions

**Command:** `pnpm verify`. **Where:** as slice 1, on `1c2c4c2` plus this slice. **Result:**
exit 0. The integration and end-to-end suites were then run twice more: every test passed
on every run, races and real-clock TOTP included.

| Suite       | Files | Tests | Duration |
| ----------- | ----- | ----- | -------- |
| unit        | 21    | 421   | 3.2s     |
| integration | 13    | 189   | 54.4s    |
| end-to-end  | 7     | 67    | 29.8s    |

New or grown in this slice:

```
unit         src/modules/identity/domain/totp.spec.ts                       46
unit         src/modules/identity/domain/recovery-codes.spec.ts              5
unit         src/modules/identity/infrastructure/secret-box.spec.ts          6
unit         src/modules/identity/application/notifications/email-templates.spec.ts  14
unit         src/common/validation/validation-helpers.spec.ts                7
unit         src/modules/authorization/domain/evaluate.spec.ts      75 -> 164
integration  test/integration/identity-mfa.spec.ts                         31
integration  test/integration/identity-administration.spec.ts              15
integration  test/integration/identity-seed.spec.ts                         3
integration  test/integration/identity-schema.spec.ts               13 -> 20
e2e          test/e2e/identity-mfa.e2e-spec.ts                              4
e2e          test/e2e/identity-authorization.e2e-spec.ts            14 -> 23
```

| Evidence                                                       | Test                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TOTP against the RFC 6238 vectors, with drift and reuse        | `totp.spec.ts` (all published SHA-1, SHA-256 and SHA-512 vectors; drift window); `identity-mfa.spec.ts`: one step either side, no further; never twice, nor an older step                                                                                                                                |
| Enrolment confirmed by a code before it takes effect (ACC-026) | `identity-mfa.spec.ts`: shows the secret once, stores it sealed, changes nothing until confirmed; takes effect on a correct code                                                                                                                                                                         |
| Recovery codes shown once, stored only as digests (ACC-028)    | `identity-mfa.spec.ts`: ten codes kept only as digests; signs in once with each; regenerating voids the old set; `identity-schema.spec.ts`: digest format, unique                                                                                                                                        |
| Sign-in asks for the second factor (ACC-030)                   | `identity-mfa.spec.ts`: a challenge and no session; an aal2 session for the code; five wrong codes end a challenge; failures count to the lock; a reset kills it                                                                                                                                         |
| Concurrent second-factor answers                               | `identity-mfa.spec.ts`: one session for three answers to one challenge; one step-up for three uses of one code                                                                                                                                                                                           |
| A replayed code is reported (ASVS 2.8.5)                       | `identity-mfa.spec.ts`: logs a replayed code and tells the person, where a mistyped one is only counted                                                                                                                                                                                                  |
| MFA mandatory and non-removable for staff (ACC-025, ADM-002)   | `evaluate.spec.ts` (second factors; staff matrix, inert in a password-only session); `identity-schema.spec.ts` (triggers, deferred check); `identity-mfa.spec.ts` (refused, replaced)                                                                                                                    |
| No staff role without a factor, under a race                   | `identity-administration.spec.ts`: never stand without a second factor, whichever of a grant and a removal wins                                                                                                                                                                                          |
| Suspension blocks sign-in and ends sessions (ACC-038)          | `identity-administration.spec.ts`: ends every session at once, refuses sign-in, voids outstanding links; reinstatement                                                                                                                                                                                   |
| Staff cannot remove each other at once                         | `identity-administration.spec.ts`: never lets two administrators suspend, or demote, each other at once                                                                                                                                                                                                  |
| Audit events for MFA changes (phase exit evidence)             | `identity-mfa.spec.ts`: `auth.mfa.enrolled`, `auth.mfa.removed`, `auth.mfa.recovery_codes_regenerated`, `auth.mfa.recovery_code_used`, `auth.mfa.challenge_*`, `auth.mfa.code_replayed`; staff actions, `identity-administration.spec.ts`                                                                |
| Negative authorization on the new routes (NFR-026)             | `identity-authorization.e2e-spec.ts`: factor routes answer another user as for no factor, refuse both organizations' administrators; admin routes refuse non-staff, organization administrators, a password-only staff session and the actor's own account; every new route refuses every bad credential |
| Seeded accounts work as documented                             | `identity-seed.spec.ts`: guest signs in; administrator signs in with the documented secret and a recovery code, with the role effective; re-runs cleanly                                                                                                                                                 |

## Slice 4: consent and account closure

**Command:** `pnpm verify`. **Where:** as slice 1, on `ccce596` plus this slice. **Result:**
exit 0. The integration and end-to-end suites were then run twice more: every test passed
on every run. OpenAPI: 27 paths; Postman: 31 requests.

| Suite       | Files | Tests | Duration |
| ----------- | ----- | ----- | -------- |
| unit        | 21    | 449   | 2.7s     |
| integration | 15    | 205   | 60.4s    |
| end-to-end  | 8     | 71    | 32.4s    |

New or grown in this slice:

```
unit         src/modules/authorization/domain/evaluate.spec.ts     164 -> 191
unit         src/modules/identity/domain/account.spec.ts            23 -> 24
integration  test/integration/identity-consent.spec.ts                      9
integration  test/integration/identity-closure.spec.ts                     11
e2e          test/e2e/identity-consent-closure.e2e-spec.ts                  4
```

| Evidence                                                       | Test                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Consent withdrawal writes a new record and leaves the original | `identity-consent.spec.ts`: withdraws marketing as a new record, leaving the grant and the service untouched                                                                                                                                                                                                    |
| Marketing separate from service consent (ACC-033)              | `identity-consent.spec.ts`: sign-in still works after withdrawal; terms and privacy cannot be withdrawn; `identity-schema.spec.ts`: marketing rests on consent                                                                                                                                                  |
| The current decision is the last recorded (ACC-034)            | `identity-consent.spec.ts`: by order of recording, not timestamp; concurrent decisions one at a time                                                                                                                                                                                                            |
| Consent state and history (ACC-035)                            | `identity-consent.spec.ts`: state against the versions in force; history newest first, paged, never another person's; `identity-consent-closure.e2e-spec.ts`                                                                                                                                                    |
| Closure anonymises and keeps what must be kept (ACC-036)       | `identity-closure.spec.ts`: erases the person, ends every way in, keeps consent and audit records; frees the address; refuses a credential for the closed account                                                                                                                                               |
| Closure is notified to the erased address (ACC-036)            | `identity-closure.spec.ts`: queued in the closing transaction with the address; sent after commit, then the row deleted; kept through a failed send and deleted once it succeeds; nothing for an open account or a refused closure; `outbox.spec.ts`: erase on delivery; `identity-consent-closure.e2e-spec.ts` |
| Closure refused while blocked, with every reason (ACC-037)     | `identity-closure.spec.ts`: contributed reasons, deduplicated, nothing changed; staff role; `identity-consent-closure.e2e-spec.ts`: 409 over HTTP                                                                                                                                                               |
| Closure wins over a sign-in it overtakes                       | `identity-closure.spec.ts`: wins over a sign-in whose password check it overtakes                                                                                                                                                                                                                               |
| Audit events for consent grant and withdrawal (phase exit)     | `identity-consent.spec.ts`: `consent.withdrawn`; `identity-registration.spec.ts`: `consent.granted`; `identity-closure.spec.ts`: `user.closed`                                                                                                                                                                  |
| Negative authorization on the new routes (NFR-026)             | `identity-authorization.e2e-spec.ts` route inventory: `GET /me/consents`, `GET` and `POST /me/consent-records`, `DELETE /me` refuse every bad credential; `identity-consent-closure.e2e-spec.ts`: never another person's records                                                                                |

## Since: the refresh cookie refuses another site (ACC-024), 2026-12-18

ACC-024 asks for a CSRF defence, tested, on every state-changing route a cookie
authenticates. Until #77 there was none to defend: every route took a bearer token. Since
#77 the refresh token is the `pmtp_refresh` cookie, and the row said otherwise until #79
corrected it to `in-progress`. The cookie's own defence, `SameSite=Strict` on a host-only
cookie limited to `/api/v1/auth`, rests on the browser, and nothing tested that a
cross-site refresh fails.

**Design.** `RefuseCrossSiteGuard` (`identity/api/cross-site.guard.ts`) sits on the three
handlers that set or read the cookie: `POST /auth/sessions`, `POST /auth/mfa-verifications`
and `POST /auth/tokens`. It runs before the body is validated or the cookie read, and
answers `403 CROSS_SITE_REQUEST_REFUSED` when:

- `Origin` is neither trusted by `CORS_ORIGINS`, exactly or by a preview pattern, nor the
  API's own origin. That covers another site, `Origin: null`, the trusted name over plain
  `http`, and a sibling under the same site that `SameSite` would let by;
- there is no `Origin` and `Sec-Fetch-Site` says `cross-site`.

A request with neither header is from a client that is not a browser, and passes. Login
CSRF is covered with the refresh: a refused sign-in opens no session and sets no cookie.
The origin matcher is shared with the WebSocket's (`isTrustedOrigin` in `cors-origins.ts`),
so the two cannot disagree about which origin is trusted.

| Evidence                                                      | Test                                                                                                                                                                                                              |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A cross-site refresh is refused, and the session is untouched | `identity-cross-site.e2e-spec.ts`: another site, an untrusted sibling, plain `http`, `Origin: null`, and `Sec-Fetch-Site: cross-site`. No cookie is set, and the same token then refreshes once from the frontend |
| The frontend, its previews and the API itself still refresh   | `identity-cross-site.e2e-spec.ts`: the trusted origin, a preview the pattern trusts, the API's own origin, `same-site`, and a client naming no origin                                                             |
| Sign-in and the second factor refuse another site             | `identity-cross-site.e2e-spec.ts`: no session opened, no cookie set; the challenge still works from the frontend                                                                                                  |
| No other route is authenticated by the cookie                 | `identity-cross-site.e2e-spec.ts`: `DELETE /me/sessions/current` with the cookie alone is `401`; `refresh-cookie-surface.spec.ts`: no source reads a cookie but the refresh helpers                               |
| Every handler that sets or reads the cookie carries the guard | `refresh-cookie-surface.spec.ts`: the three handlers, by parsing the controller                                                                                                                                   |

**Mutation runs**, each restored:

- the guard removed from the refresh: 5 of 13 e2e tests and the surface test fail;
- `Sec-Fetch-Site` ignored: 2 fail;
- the API's own origin no longer allowed: 1 fails.

**Matrix:** ACC-024 `in-progress` to `verified`.

**Contract:** a new error code, `CROSS_SITE_REQUEST_REFUSED` (403), documented on the three
routes. No shape changes.
