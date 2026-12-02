# CLAUDE.md

Instructions for Claude Code working in this repository. Read this first, every session.

## What this is

Backend for a property marketplace that does four jobs on one catalogue: property
discovery for sale and long-term rent, short-stay accommodation sold as dated inventory,
consented live tracking for physical viewings, and governed distribution to agencies and
partners.

Backend only. No frontend lives here. A separate frontend engineer consumes this API, so
the contract is a product, not an afterthought.

The requirement baseline is `SRS-PMTP-001`. Requirement IDs look like `BOOK-017`,
`TRK-021`, `INV-A3`. Cite them in commits, tests and PRs.

## The five invariants

These are the whole reason this codebase is careful. Everything else is negotiable; these
are not. Full statements in `docs/architecture/invariants.md`.

| ID    | Invariant                                                                             |
| ----- | ------------------------------------------------------------------------------------- |
| INV-A | Inventory is never double-sold. Enforced by database constraints, never app checks.   |
| INV-B | Money is server-computed, provider-verified, and recorded in an immutable ledger.     |
| INV-C | Location sharing is consented, task-bounded, revocable, and stops dead on terminate.  |
| INV-D | A visible listing always has live authority behind it: ownership or a valid mandate.  |
| INV-E | No partner reads outside its scope, and no integration is claimed without a contract. |

A feature touching any of these is not done until its evidence tests pass. Code review is
not evidence.

## Commands

```bash
pnpm bootstrap          # install, build contracts, create .env from the example
pnpm db:up          # start Postgres and Redis in Docker
pnpm db:migrate     # apply migrations
pnpm db:seed        # deterministic synthetic seed data
pnpm dev            # run the API with reload

pnpm verify         # format, lint, typecheck, build, all tests. Run before every commit.

pnpm test:unit         # fast, no I/O
pnpm test:integration  # real Postgres, real Redis
pnpm test:e2e          # full HTTP through a booted app
pnpm test:smoke        # shallow checks against a running deployment

pnpm docs:api       # regenerate OpenAPI and the Postman collection
```

If `pnpm verify` does not pass, the work is not finished. Do not report it as finished.

## How to work here

**Vertical slices, not layers.** A slice ships a migration, contracts, domain logic, an
endpoint, authorization, tests and docs together. Never a week of entities followed by a
week of controllers.

**Phase prompts drive the build.** `docs/prompts/` holds one prompt per phase. Work the
current phase to completion, prove it, then move on. Do not start a later phase while an
earlier invariant lacks evidence.

**Definition of done** for any slice:

1. Migration written by hand, applied to a fresh database and to a populated one.
2. Types added to `packages/contracts` and exported, because the frontend needs them.
3. Authorization enforced in the use-case, not only on the route.
4. Unit, integration and e2e tests passing, covering every state transition.
5. Invariant evidence recorded where `INV-*` applies.
6. OpenAPI regenerated, Postman regenerated.
7. `docs/requirements/traceability-matrix.md` updated in the same commit.
8. `pnpm verify` green.

## Architecture rules

- **Modular monolith.** One deployable, hard module boundaries. A module is reachable only
  through `src/modules/<name>/public.ts`. ESLint enforces this; do not add exceptions.
- **Layering inside a module:** `api/` (controllers, DTOs) depends on `application/`
  (use-cases) depends on `domain/` (entities, rules). `infrastructure/` implements ports
  defined in `domain/`. Dependencies point inward, never outward.
- **Controllers are thin.** Parse, delegate to one use-case, serialise. No business logic,
  no repository access, no conditionals about domain state.
- **No God services.** A use-case class does one thing and is named for it:
  `CreateBookingHoldUseCase`, not `BookingService.doEverything`.
- **Providers sit behind ports.** No provider SDK type ever appears in `domain/` or
  `application/`. Every port has a deterministic fake used by tests.
- **Redis is never a source of truth** for money or inventory. Cache, queues, rate limits
  only.

## Non-negotiable coding rules

- **Money** is an integer in minor units plus an ISO 4217 code. Never a float, never a
  bare number. Use the `Money` helpers in `@officialjwise/property-booking-contracts`
  (imported throughout as `@contracts`).
- **Time** is UTC in the database. A stay date, an availability date and a cancellation
  deadline are _local calendar dates in the property's IANA zone_, not instants. Never use
  the server's local zone for anything.
- **Validation** at the edge with DTOs, unknown fields rejected. **Serialisation** through
  an explicit allowlist, never by returning an entity.
- **Errors** use the typed envelope with a stable machine-readable code. Never leak a
  stack trace, a SQL string or an internal id.
- **Every mutation that creates money or inventory effects requires `Idempotency-Key`.**
- **Never log** a credential, token, OTP, full payment payload, verification document or
  precise coordinate. The redaction layer is not optional.
- **Never commit a secret.** `.env.example` holds placeholders only.
- `any` is a lint error. So is a floating promise. Fix them, do not suppress them. A
  suppression comment needs a stated reason on the line above.

## Database rules

- Migrations are **hand-written SQL inside the migration class**. Never trust a generated
  migration without reading every line.
- Forward-only. A migration that has shipped is never edited; write another.
- Every foreign key has an index. Every unique business rule has a unique constraint.
- Correctness that matters lives in the database: exclusion constraints for date ranges,
  check constraints for capacity and money, unique constraints for idempotency.
- Nothing that has carried a transaction is hard-deleted. Archive and anonymise.
- Coordinates are canonical `numeric` latitude and longitude. PostGIS geography and its
  GIST index are created when the extension exists. See `docs/architecture/adr/ADR-0005`.

## API rules

Full standard in `docs/engineering/rest-api-standards.md`. The short version:

- Base path `/api/v1`. Plural nouns, no verbs in paths.
- `POST` creates and returns `201` with the resource. `PATCH` partially updates. `DELETE`
  returns `204`. Never `200 {"success": false}`.
- Cursor pagination on every collection, capped page size, no unbounded list.
- Every response carries `X-Correlation-Id`. Every error carries the same id in its body.
- Status codes mean what they mean: `401` not authenticated, `403` authenticated and
  refused, `404` when revealing existence would leak, `409` conflict, `422` validation.

## Git and releases

- Branches: `feat/<area>-<short>`, `fix/…`, `chore/…`. Never commit to `main`.
- Conventional Commits. The scope is the module. Reference requirement IDs in the body.
- Squash merge to `main`. `main` is always releasable.
- Tags are `v<major>.<minor>.<patch>`. Pushing a tag runs the release workflow, which
  publishes `@officialjwise/property-booking-contracts` to GitHub Packages and attaches
  `openapi.json`, the Postman collection and the contracts tarball to the GitHub release.
  **This is how the frontend engineer gets types.** Breaking the API contract without a
  version bump and release notes breaks them.

## What to skip

Speed matters, so do not spend time on: abstractions with one implementation and no second
planned, an ADR for a reversible choice, interfaces over DTOs, barrel files for internal
folders, test coverage percentage targets, commenting what the code already says, or
refactoring a module you were not asked to touch.

Do not skip: the invariant evidence, the migration review, the authorization tests, the
contracts package, or `pnpm verify`.

## Current state

Phase 0 is complete: workspace, config, logging, errors, correlation, health, Swagger,
database layer, audit, outbox, idempotency, the test harness and CI all exist and pass.

Start at `docs/prompts/phase-01-identity-and-access.md`.
