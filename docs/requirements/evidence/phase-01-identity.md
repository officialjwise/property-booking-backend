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

| Evidence                                                  | Test                                                                                                                                                                                                                                                                                                                      | Status                                                          |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Uniform authentication failure, on body and on timing     | `e2e/identity-uniform-failure.e2e-spec.ts` (identical body; medians within 1.5x), `integration/identity-registration.spec.ts` (one hash verification per failure, same cost)                                                                                                                                              | passing                                                         |
| Refresh reuse detection                                   | `integration/identity-sessions.spec.ts` (refresh rotation, concurrent use, audit, notice), `e2e/identity-journey.e2e-spec.ts`                                                                                                                                                                                             | passing                                                         |
| A negative authorization test on every route of the phase | `e2e/identity-authorization.e2e-spec.ts`: every operation in the OpenAPI document is either allowlisted public or refuses no session, a forged, an unsigned, an expired and a revoked token; identifier routes refuse another user, another organization's administrator and the owner's own organization's administrator | passing for the routes so far                                   |
| Audit events for authentication                           | login success and failure, `integration/identity-lockout.spec.ts`; token reuse, `identity-sessions.spec.ts`; consent grant, `identity-registration.spec.ts`                                                                                                                                                               | passing; MFA change and consent withdrawal pending their slices |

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
