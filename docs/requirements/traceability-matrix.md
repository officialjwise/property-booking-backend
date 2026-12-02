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

| ID                                                                       | Requirement                                                 | Module             | Implementation                                         | Tests                                                        | Status      |
| ------------------------------------------------------------------------ | ----------------------------------------------------------- | ------------------ | ------------------------------------------------------ | ------------------------------------------------------------ | ----------- |
| PLT-001                                                                  | One audit facility, append-only, with actor and correlation | audit              | `modules/audit/application/audit.service.ts`           | `test/integration/audit.spec.ts`                             | verified    |
| PLT-003                                                                  | Audit writing is not bypassable                             | audit              | migration trigger `audit_events_append_only`           | `test/integration/audit.spec.ts` (append-only enforcement)   | verified    |
| PLT-004                                                                  | Audit payloads carry references, not contents               | audit              | `audit-event.entity.ts` metadata                       | `test/integration/audit.spec.ts`                             | verified    |
| PLT-006                                                                  | Outbox written in the same transaction as the state change  | outbox             | `modules/outbox/application/outbox.service.ts`         | `test/integration/outbox.spec.ts`                            | verified    |
| PLT-007                                                                  | At-least-once delivery, idempotent consumers                | outbox             | `outbox-relay.service.ts`                              | `test/integration/outbox.spec.ts`                            | verified    |
| PLT-008                                                                  | No external side effect before commit                       | outbox             | `outbox.service.ts` requires an `EntityManager`        | `test/integration/outbox.spec.ts` (rollback)                 | verified    |
| PLT-009                                                                  | Failed delivery retries with backoff, then dead-letters     | outbox             | `outbox-relay.service.ts` `markFailed`                 | `test/integration/outbox.spec.ts` (failure handling)         | verified    |
| PLT-012                                                                  | Queue depth and dead letter count are observable            | outbox             | `outbox-relay.service.ts` `backlog()`                  | `test/integration/outbox.spec.ts`                            | verified    |
| PLT-013                                                                  | One idempotency facility for money and inventory mutations  | common/idempotency | `idempotency.service.ts`, `idempotency.interceptor.ts` | `test/integration/idempotency.spec.ts`                       | verified    |
| PLT-014                                                                  | Idempotency enforced by a unique constraint                 | common/idempotency | migration `idempotency_records_key_uniq`               | `test/integration/migrations.spec.ts`, `idempotency.spec.ts` | verified    |
| PLT-015                                                                  | A concurrent retry does not execute twice                   | common/idempotency | `idempotency.service.ts` `claim`                       | `test/integration/idempotency.spec.ts` (concurrent)          | verified    |
| PLT-016                                                                  | Idempotency records expire                                  | common/idempotency | `purgeExpired`                                         | `test/integration/idempotency.spec.ts` (expiry)              | verified    |
| PLT-019                                                                  | Money is integer minor units plus ISO 4217                  | contracts          | `packages/contracts/src/common/money.ts`               | `test/unit/money.spec.ts`                                    | verified    |
| PLT-020                                                                  | Currencies without two decimals handled correctly           | contracts          | `minorUnitExponent`                                    | `test/unit/money.spec.ts`                                    | verified    |
| PLT-021                                                                  | Rounding happens once, with a stated rule                   | contracts          | `multiplyMoney`, `allocateMoney`                       | `test/unit/money.spec.ts`                                    | verified    |
| PLT-023                                                                  | Instants in UTC, property time zone stored                  | contracts          | `branded.ts` `IsoDateTime`, `TimeZoneId`               | `test/unit/branded.spec.ts`                                  | verified    |
| PLT-024                                                                  | Stay dates are local calendar dates                         | contracts          | `branded.ts` `IsoDate`                                 | `test/unit/branded.spec.ts`                                  | verified    |
| PLT-027                                                                  | Never rely on the server's local time zone                  | all                | `TZ=UTC` in test setup, `Clock` injected               | `src/common/clock/clock.spec.ts`                             | verified    |
| PLT-028                                                                  | API versioned at `/api/v1`                                  | bootstrap          | `create-app.ts` global prefix                          | `test/e2e/api-contract.e2e-spec.ts`                          | verified    |
| PLT-029                                                                  | Correlation id on every request, log and error              | common/correlation | `correlation.middleware.ts`, `request-context.ts`      | `test/e2e/health.e2e-spec.ts`                                | verified    |
| PLT-030                                                                  | One typed error envelope, no internal leakage               | common/errors      | `all-exceptions.filter.ts`, `app-error.ts`             | `test/e2e/api-contract.e2e-spec.ts`, `app-error.spec.ts`     | verified    |
| PLT-032                                                                  | DTO validation, unknown fields rejected                     | common/validation  | `validation.pipe.ts`                                   | `test/e2e/api-contract.e2e-spec.ts`                          | verified    |
| PLT-033                                                                  | OpenAPI generated from the implementation, checked in CI    | bootstrap          | `swagger.ts`, `generate-openapi.ts`, CI `contract` job | CI                                                           | verified    |
| PLT-037                                                                  | Liveness and readiness endpoints                            | health             | `modules/health/`                                      | `test/e2e/health.e2e-spec.ts`                                | verified    |
| PLT-038                                                                  | Start only when configuration validates                     | config             | `env.schema.ts`, `parseEnv`                            | `src/config/env.schema.spec.ts`                              | verified    |
| PLT-040                                                                  | Migrations forward-only, run on a fresh database            | database           | `migrations/`, `db:fresh`                              | `test/integration/migrations.spec.ts`, CI                    | verified    |
| PLT-002, 005, 010, 011, 017, 018, 022, 025, 026, 031, 034, 035, 036, 039 | Remaining platform requirements                             | —                  | —                                                      | —                                                            | not-started |

## NFR: non-functional

| ID                 | Requirement                                                           | Implementation                                | Tests                                  | Status      |
| ------------------ | --------------------------------------------------------------------- | --------------------------------------------- | -------------------------------------- | ----------- |
| NFR-019            | Graceful degradation on provider loss                                 | `health.service.ts` degraded status for Redis | `test/e2e/health.e2e-spec.ts`          | in-progress |
| NFR-025            | Secrets from a manager, never committed                               | `.env.example` placeholders, gitleaks in CI   | CI `security` job                      | verified    |
| NFR-027            | Dependencies scanned, critical blocks release                         | CI `security` job                             | CI                                     | verified    |
| NFR-036            | Logs redacted of sensitive values                                     | `common/logging/redaction.ts`                 | `src/common/logging/redaction.spec.ts` | verified    |
| NFR-040            | No real personal data outside production                              | deterministic synthetic seed                  | `platform.seed.ts`                     | verified    |
| NFR-046            | Module boundaries enforced in CI                                      | `eslint.config.mjs` `no-restricted-imports`   | CI `quality` job                       | verified    |
| NFR-047            | Lint, types and tests block merge                                     | `.github/workflows/ci.yml`                    | CI                                     | verified    |
| NFR-049            | Decisions recorded as ADRs                                            | `docs/architecture/adr/`                      | Inspection                             | verified    |
| NFR-050            | No provider type in domain code                                       | ports and adapters, fakes in tests            | Inspection                             | in-progress |
| NFR-051            | Runs locally with one documented command                              | `pnpm setup`, `docker-compose.yml`            | Demonstration                          | verified    |
| Remaining NFR rows | Performance, capacity, availability, security, privacy, observability | —                                             | —                                      | not-started |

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

## ACC, ORG, TRU, PROP, SEA, LEAD, TRK, RATE, BOOK, PAY, MSG, ADS, PRT, ADM, ANL

`not-started`. Each phase prompt in [`../prompts/`](../prompts/) lists the IDs it must
satisfy, and the phase is not closed until its rows here read `verified`.

## Summary

| Family | Total | Verified | In progress | Not started |
| ------ | ----- | -------- | ----------- | ----------- |
| PLT    | 40    | 26       | 0           | 14          |
| NFR    | 53    | 8        | 2           | 43          |
| INV    | 40    | 0        | 0           | 40          |
| Others | ~480  | 0        | 0           | ~480        |
