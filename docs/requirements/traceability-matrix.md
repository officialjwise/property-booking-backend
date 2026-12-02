# Traceability matrix

One row per requirement, linking SRS-PMTP-001 to the code and the test that proves it.

**Updated in the same commit as the code, never afterwards.** A matrix maintained at the
end of a phase is a work of fiction written from memory.

## Status values

| Status        | Meaning                                                            |
| ------------- | ------------------------------------------------------------------ |
| `not-started` | No code exists                                                     |
| `in-progress` | Partially implemented, on a branch                                 |
| `implemented` | Code merged to `main`                                              |
| `verified`    | Its named test or demonstration has run and the output is recorded |
| `withdrawn`   | No longer required. Keeps its ID, with a reason                    |

`implemented` and `verified` are different. Code merged is not proof.

## Caveat on origin

The SRS PDF referenced in the original brief was never supplied, so SRS-PMTP-001 is the
originating specification rather than a restatement of an earlier one. Rows derived from
product intent rather than a stated requirement are marked `[DERIVED]` and need product
owner confirmation. If an earlier brief exists, reconcile it before treating any row as
approved.

---

## PLT: platform services

| ID                                                                  | Requirement                                                 | Module             | Implementation                                         | Tests                                                                                                     | Status      |
| ------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------ | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ----------- |
| PLT-001                                                             | One audit facility, append-only, with actor and correlation | audit              | `modules/audit/application/audit.service.ts`           | `test/integration/audit.spec.ts`                                                                          | verified    |
| PLT-003                                                             | Audit writing is not bypassable                             | audit              | migration trigger `audit_events_append_only`           | `test/integration/audit.spec.ts` (append-only enforcement)                                                | verified    |
| PLT-004                                                             | Audit payloads carry references, not contents               | audit              | `audit-event.entity.ts` metadata                       | `test/integration/audit.spec.ts`                                                                          | verified    |
| PLT-006                                                             | Outbox written in the same transaction as the state change  | outbox             | `modules/outbox/application/outbox.service.ts`         | `test/integration/outbox.spec.ts`                                                                         | verified    |
| PLT-007                                                             | At-least-once delivery, idempotent consumers                | outbox             | `outbox-relay.service.ts`                              | `test/integration/outbox.spec.ts`                                                                         | verified    |
| PLT-008                                                             | No external side effect before commit                       | outbox             | `outbox.service.ts` requires an `EntityManager`        | `test/integration/outbox.spec.ts` (rollback)                                                              | verified    |
| PLT-009                                                             | Failed delivery retries with backoff, then dead-letters     | outbox             | `outbox-relay.service.ts` `markFailed`                 | `test/integration/outbox.spec.ts` (failure handling)                                                      | verified    |
| PLT-012                                                             | Queue depth and dead letter count are observable            | outbox             | `outbox-relay.service.ts` `backlog()`                  | `test/integration/outbox.spec.ts`                                                                         | verified    |
| PLT-013                                                             | One idempotency facility for money and inventory mutations  | common/idempotency | `idempotency.service.ts`, `idempotency.interceptor.ts` | `test/integration/idempotency.spec.ts`                                                                    | verified    |
| PLT-014                                                             | Idempotency enforced by a unique constraint                 | common/idempotency | migration `idempotency_records_key_uniq`               | `test/integration/migrations.spec.ts`, `idempotency.spec.ts`                                              | verified    |
| PLT-015                                                             | A concurrent retry does not execute twice                   | common/idempotency | `idempotency.service.ts` `claim`                       | `test/integration/idempotency.spec.ts` (concurrent)                                                       | verified    |
| PLT-016                                                             | Idempotency records expire                                  | common/idempotency | `purgeExpired`                                         | `test/integration/idempotency.spec.ts` (expiry)                                                           | verified    |
| PLT-019                                                             | Money is integer minor units plus ISO 4217                  | contracts          | `packages/contracts/src/common/money.ts`               | `test/unit/money.spec.ts`                                                                                 | verified    |
| PLT-020                                                             | Currencies without two decimals handled correctly           | contracts          | `minorUnitExponent`                                    | `test/unit/money.spec.ts`                                                                                 | verified    |
| PLT-021                                                             | Rounding happens once, with a stated rule                   | contracts          | `multiplyMoney`, `allocateMoney`                       | `test/unit/money.spec.ts`                                                                                 | verified    |
| PLT-023                                                             | Instants in UTC, property time zone stored                  | contracts          | `branded.ts` `IsoDateTime`, `TimeZoneId`               | `test/unit/branded.spec.ts`                                                                               | verified    |
| PLT-024                                                             | Stay dates are local calendar dates                         | contracts          | `branded.ts` `IsoDate`                                 | `test/unit/branded.spec.ts`                                                                               | verified    |
| PLT-027                                                             | Never rely on the server's local time zone                  | all                | `TZ=UTC` in test setup, `Clock` injected               | `src/common/clock/clock.spec.ts`                                                                          | verified    |
| PLT-028                                                             | API versioned at `/api/v1`                                  | bootstrap          | `create-app.ts` global prefix                          | `test/e2e/api-contract.e2e-spec.ts`                                                                       | verified    |
| PLT-029                                                             | Correlation id on every request, log and error              | common/correlation | `correlation.middleware.ts`, `request-context.ts`      | `test/e2e/health.e2e-spec.ts`                                                                             | verified    |
| PLT-030                                                             | One typed error envelope, no internal leakage               | common/errors      | `all-exceptions.filter.ts`, `app-error.ts`             | `test/e2e/api-contract.e2e-spec.ts`, `app-error.spec.ts`                                                  | verified    |
| PLT-032                                                             | DTO validation, unknown fields rejected                     | common/validation  | `validation.pipe.ts`                                   | `test/e2e/api-contract.e2e-spec.ts`                                                                       | verified    |
| PLT-033                                                             | OpenAPI generated from the implementation, checked in CI    | bootstrap          | `swagger.ts`, `generate-openapi.ts`, CI `contract` job | CI                                                                                                        | verified    |
| PLT-037                                                             | Liveness and readiness endpoints                            | health             | `modules/health/`                                      | `test/e2e/health.e2e-spec.ts`                                                                             | verified    |
| PLT-038                                                             | Start only when configuration validates                     | config             | `env.schema.ts`, `parseEnv`                            | `src/config/env.schema.spec.ts`                                                                           | verified    |
| PLT-040                                                             | Migrations forward-only, run on a fresh database            | database           | `migrations/`, `db:fresh`                              | `test/integration/migrations.spec.ts`, CI                                                                 | verified    |
| PLT-002                                                             | Authentication events are audited                           | identity           | `AuditService` from every identity use-case            | `test/integration/identity-lockout.spec.ts`, `identity-sessions.spec.ts`, `identity-registration.spec.ts` | in-progress |
| PLT-005, 010, 011, 017, 018, 022, 025, 026, 031, 034, 035, 036, 039 | Remaining platform requirements                             | —                  | —                                                      | —                                                                                                         | not-started |

## NFR: non-functional

| ID                 | Requirement                                                           | Implementation                                | Tests                                         | Status      |
| ------------------ | --------------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------- | ----------- |
| NFR-019            | Graceful degradation on provider loss                                 | `health.service.ts` degraded status for Redis | `test/e2e/health.e2e-spec.ts`                 | in-progress |
| NFR-025            | Secrets from a manager, never committed                               | `.env.example` placeholders, gitleaks in CI   | CI `security` job                             | verified    |
| NFR-026            | A negative authorization test on every identifier-bearing route       | route inventory from OpenAPI; per-route cases | `test/e2e/identity-authorization.e2e-spec.ts` | in-progress |
| NFR-027            | Dependencies scanned, critical blocks release                         | CI `security` job                             | CI                                            | verified    |
| NFR-036            | Logs redacted of sensitive values                                     | `common/logging/redaction.ts`                 | `src/common/logging/redaction.spec.ts`        | verified    |
| NFR-040            | No real personal data outside production                              | deterministic synthetic seed                  | `platform.seed.ts`                            | verified    |
| NFR-046            | Module boundaries enforced in CI                                      | `eslint.config.mjs` `no-restricted-imports`   | CI `quality` job                              | verified    |
| NFR-047            | Lint, types and tests block merge                                     | `.github/workflows/ci.yml`                    | CI                                            | verified    |
| NFR-049            | Decisions recorded as ADRs                                            | `docs/architecture/adr/`                      | Inspection                                    | verified    |
| NFR-050            | No provider type in domain code                                       | ports and adapters, fakes in tests            | Inspection                                    | in-progress |
| NFR-051            | Runs locally with one documented command                              | `pnpm bootstrap`, `docker-compose.yml`        | Demonstration                                 | verified    |
| Remaining NFR rows | Performance, capacity, availability, security, privacy, observability | —                                             | —                                             | not-started |

## INV: invariant evidence

| ID            | Evidence                             | Test    | Status      |
| ------------- | ------------------------------------ | ------- | ----------- |
| INV-A1 to A7  | Inventory is never double-sold       | Phase 6 | not-started |
| INV-B1 to B10 | Payment accounting is auditable      | Phase 7 | not-started |
| INV-C1 to C10 | Tracking is consented and revocable  | Phase 5 | not-started |
| INV-D1 to D7  | Listing authority                    | Phase 3 | not-started |
| INV-E1 to E6  | Partner scope and integration claims | Phase 8 | not-started |

The platform foundations these depend on are in place: the idempotency facility (INV-A4,
INV-B3, INV-B7), the append-only audit trail (INV-B6, INV-C10) and the transactional
outbox.

## ACC: accounts, authentication, sessions, MFA, consent

Phase 1. Design and evidence in [`../architecture/identity-and-access.md`](../architecture/identity-and-access.md);
recorded runs in [`evidence/phase-01-identity.md`](evidence/phase-01-identity.md).

† The statement is reconstructed from the phase 1 prompt's area headings, because the
SRS text for that ID is not in the repository. Reconcile with SRS-PMTP-001 before
treating the wording as approved.

Paths below are under `apps/api/`. `id/` is `src/modules/identity/`.

| ID      | Requirement                                                                                         | Implementation                                                                                                      | Tests                                                                                                          | Status      |
| ------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ----------- |
| ACC-001 | † Self-service registration by email address                                                        | `id/application/registration/register-account.use-case.ts`                                                          | `test/integration/identity-registration.spec.ts`, `test/e2e/identity-journey.e2e-spec.ts`                      | verified    |
| ACC-002 | One account per person; roles and memberships attach to it                                          | `users`, `user_platform_roles`, `authorization/domain/subject.ts`                                                   | `authorization/domain/evaluate.spec.ts`, `organization-scope.spec.ts`                                          | verified    |
| ACC-003 | † An address belongs to one account, compared case-insensitively                                    | `users_email_normalized_uniq`, `id/domain/email.ts`                                                                 | `test/integration/identity-schema.spec.ts`, `identity-registration.spec.ts` (concurrent)                       | verified    |
| ACC-004 | The accepted terms and privacy versions are recorded, and must be the versions in force             | `id/application/registration/verify-email.use-case.ts`, `GET /legal-notices`                                        | `test/integration/identity-registration.spec.ts`                                                               | verified    |
| ACC-005 | † An account is usable only after its address is verified                                           | `verify-email.use-case.ts`; unverified sign-in fails uniformly                                                      | `identity-registration.spec.ts`, `test/e2e/identity-uniform-failure.e2e-spec.ts`                               | verified    |
| ACC-006 | Tokens and one-time codes stored only as hashes, expire within 15 minutes, single use               | `verification_tokens` and `verification_tokens_lifetime_bounded`, `id/application/shared/one-time-token.service.ts` | `identity-registration.spec.ts` (one-time tokens), `identity-schema.spec.ts`, `id/domain/tokens.spec.ts`       | verified    |
| ACC-007 | † Registration does not reveal whether an address is registered                                     | `register-account.use-case.ts`                                                                                      | `identity-registration.spec.ts` (identical answers, per-account notice cooldown)                               | verified    |
| ACC-008 | Profile: display name, phone, locale, time zone                                                     | `PATCH /me`, `id/application/account/update-profile.use-case.ts`                                                    | `test/e2e/identity-journey.e2e-spec.ts`                                                                        | verified    |
| ACC-009 | † Account lifecycle: pending, active, suspended, closed; only an active account signs in            | `id/domain/account.ts`, per-request status check                                                                    | `id/domain/account.spec.ts`, `identity-sessions.spec.ts` (suspension race)                                     | in-progress |
| ACC-010 | Social or federated sign-in (P2)                                                                    | —                                                                                                                   | —                                                                                                              | not-started |
| ACC-011 | Password policy, including a breached-credential check                                              | `id/domain/password-policy.ts`, `id/infrastructure/corpus-breached-password-checker.ts`                             | `id/domain/password-policy.spec.ts`, `identity-registration.spec.ts`                                           | verified    |
| ACC-012 | Argon2id with parameters in the hash; rehash on sign-in when outdated                               | `id/infrastructure/password-hashers.ts`, `sign-in.use-case.ts`                                                      | `id/infrastructure/password-hashers.spec.ts`, `identity-sessions.spec.ts` (hash upgrade)                       | verified    |
| ACC-013 | † Credentials never stored or logged in plain text; Argon2id with a scrypt fallback                 | `PasswordHasher` port, `user_credentials_hash_self_describing`, redaction list                                      | `password-hashers.spec.ts`, `identity-schema.spec.ts`, `common/logging/redaction.spec.ts`                      | verified    |
| ACC-014 | Unknown identifier, wrong credential and unverified account indistinguishable in content and timing | `sign-in.use-case.ts`, `id/application/credentials/credential-verifier.ts`                                          | `test/e2e/identity-uniform-failure.e2e-spec.ts`, `identity-registration.spec.ts`                               | verified    |
| ACC-015 | Rate limit per identifier and per source address, with progressive delay                            | `id/application/credentials/attempt-throttle.ts`, `id/domain/login-throttle.ts`                                     | `test/integration/identity-lockout.spec.ts`, `id/domain/login-throttle.spec.ts`                                | verified    |
| ACC-016 | A temporary lock after repeated failures, which a password reset does not lift                      | `login-throttle.ts` (lock computed from failures), `credential-replacer.ts`                                         | `test/integration/identity-lockout.spec.ts`, `identity-credentials.spec.ts` (reset does not lift the lock)     | verified    |
| ACC-017 | † A credential change ends the person's other sessions                                              | `id/application/credentials/credential-replacer.ts`                                                                 | `test/integration/identity-credentials.spec.ts`, `test/e2e/identity-credentials.e2e-spec.ts`                   | verified    |
| ACC-018 | † Short-lived access tokens, checked against the session on every request                           | `id/domain/tokens.ts`, `id/application/sessions/authenticate-access-token.use-case.ts`                              | `id/domain/tokens.spec.ts`, `access-token.service.spec.ts`, `identity-sessions.spec.ts`                        | verified    |
| ACC-019 | Refresh tokens rotate and are single use                                                            | `id/application/sessions/refresh-session.use-case.ts`                                                               | `identity-sessions.spec.ts` (rotation, concurrent use)                                                         | verified    |
| ACC-020 | Reuse of a consumed refresh token ends the whole family and raises a security event                 | `refresh-session.use-case.ts`                                                                                       | `identity-sessions.spec.ts` (family, audit, notice), `test/e2e/identity-journey.e2e-spec.ts`                   | verified    |
| ACC-021 | † A person can list their live sessions                                                             | `GET /me/sessions`                                                                                                  | `identity-journey.e2e-spec.ts`, `identity-sessions.spec.ts` (idle list)                                        | verified    |
| ACC-022 | † A person can end any of their sessions, effective within the access token lifetime                | `DELETE /me/sessions/{id}`, per-request session check                                                               | `identity-sessions.spec.ts` (revocation), `test/e2e/identity-authorization.e2e-spec.ts`                        | verified    |
| ACC-023 | † Signing out ends the current session                                                              | `DELETE /me/sessions/current`                                                                                       | `identity-journey.e2e-spec.ts`, `identity-sessions.spec.ts`                                                    | verified    |
| ACC-024 | † Sessions have an absolute lifetime and an idle timeout                                            | `id/domain/session-lifetime.ts`                                                                                     | `identity-sessions.spec.ts` (absolute, idle)                                                                   | verified    |
| ACC-025 | MFA is mandatory and non-removable for every platform staff role                                    | effective roles only at `aal2`, `authorization/domain/subject.ts`                                                   | `authorization/domain/evaluate.spec.ts`                                                                        | in-progress |
| ACC-026 | † TOTP enrolment, confirmed by a code before it takes effect                                        | —                                                                                                                   | —                                                                                                              | not-started |
| ACC-027 | TOTP drift of at most one step; a used code cannot be reused in its window                          | —                                                                                                                   | —                                                                                                              | not-started |
| ACC-028 | Recovery codes shown once, stored only as hashes                                                    | —                                                                                                                   | —                                                                                                              | not-started |
| ACC-029 | Step-up before sensitive operations                                                                 | `authorization/domain/step-up.ts`, `@RequireStepUp`, `POST /me/step-ups`                                            | `evaluate.spec.ts`, `identity-credentials.spec.ts`, `e2e/identity-credentials.e2e-spec.ts`; MFA changes follow | in-progress |
| ACC-030 | † Sign-in asks for the second factor when one is enrolled                                           | —                                                                                                                   | —                                                                                                              | not-started |
| ACC-031 | † Password reset by a single-use emailed link, answered identically for every address               | `id/application/credentials/request-password-reset.use-case.ts`, `confirm-password-reset.use-case.ts`               | `test/integration/identity-credentials.spec.ts`, `test/e2e/identity-credentials.e2e-spec.ts`                   | verified    |
| ACC-032 | A consent record per purpose with lawful basis, notice version, timestamp and mechanism             | `consent_records`, `id/application/consent/consent-ledger.ts`                                                       | `identity-registration.spec.ts`; consent endpoints follow                                                      | in-progress |
| ACC-033 | Marketing consent separate from service consent                                                     | `consent_records_marketing_is_consent`, `id/domain/account.ts`                                                      | `identity-schema.spec.ts`, `id/domain/account.spec.ts`                                                         | in-progress |
| ACC-034 | Withdrawal is a new event, never an amendment                                                       | `consent_records_append_only` trigger                                                                               | `identity-schema.spec.ts`                                                                                      | in-progress |
| ACC-035 | † A person can see their consent state and history                                                  | —                                                                                                                   | —                                                                                                              | not-started |
| ACC-036 | Closure anonymises personal data and keeps financial, booking and audit records                     | `users_closed_is_anonymised`                                                                                        | `identity-schema.spec.ts`; closure follows                                                                     | in-progress |
| ACC-037 | Closure is refused while a booking, payment or dispute is open, and says why                        | —                                                                                                                   | —                                                                                                              | not-started |
| ACC-038 | † Suspension by staff blocks sign-in and ends the person's sessions                                 | —                                                                                                                   | —                                                                                                              | not-started |

## ADM: administration, phase 1 rows

| ID      | Requirement                                                                 | Implementation                                                    | Tests                                                                | Status      |
| ------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------- | ----------- |
| ADM-001 | Platform staff roles, held on a person's account                            | `user_platform_roles`, `@Roles`, `RolesGuard`                     | `authorization/domain/evaluate.spec.ts`; granting follows            | in-progress |
| ADM-002 | Staff roles require MFA                                                     | effective roles only in an `aal2` session                         | `evaluate.spec.ts` (effective platform roles)                        | in-progress |
| ADM-003 | Authorization in the use-case, against the action and the resource          | `AuthorizationService.ensure`, `authorization/domain/evaluate.ts` | `evaluate.spec.ts`, `test/e2e/identity-authorization.e2e-spec.ts`    | verified    |
| ADM-004 | Privileged and security-relevant actions audited with actor and correlation | `modules/audit/application/audit.service.ts`                      | `test/integration/audit.spec.ts`, `identity-lockout.spec.ts` (audit) | verified    |
| ADM-005 | The audit trail is append-only                                              | migration trigger `audit_events_append_only`                      | `test/integration/audit.spec.ts` (append-only enforcement)           | verified    |

## ORG: phase 1 groundwork

| ID      | Requirement                                                        | Implementation                                             | Tests                                     | Status      |
| ------- | ------------------------------------------------------------------ | ---------------------------------------------------------- | ----------------------------------------- | ----------- |
| ORG-006 | Organization scoping in the data access layer (ADR-0008, proposed) | `authorization/infrastructure/tenant-scoped-repository.ts` | `test/integration/tenant-scoping.spec.ts` | in-progress |

The mechanism is proven against a fixture table. Phase 2 applies it to the organization
tables and closes the row.

## ORG (except ORG-006), TRU, PROP, SEA, LEAD, TRK, RATE, BOOK, PAY, MSG, ADS, PRT, ADM (except ADM-001 to ADM-005), ANL

`not-started`. Each phase prompt in [`../prompts/`](../prompts/) lists the IDs it must
satisfy, and the phase is not closed until its rows here read `verified`.

## Summary

| Family | Total | Verified | In progress | Not started |
| ------ | ----- | -------- | ----------- | ----------- |
| ACC    | 38    | 23       | 7           | 8           |
| ADM    | 33    | 3        | 2           | 28          |
| PLT    | 40    | 26       | 1           | 13          |
| NFR    | 53    | 8        | 3           | 42          |
| INV    | 40    | 0        | 0           | 40          |
| Others | ~410  | 0        | 1           | ~409        |
