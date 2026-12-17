# Property Booking Backend

Backend for a property marketplace that does four jobs on one catalogue:

- **Discovery** of property for sale, long-term rent, land and commercial space
- **Short-stay booking** with rate plans, calendar inventory, holds, payment and cancellation
- **Viewings** with assignment, dispatch and consented live tracking
- **Distribution** to agencies and contracted partners, with referral attribution

Backend only. A separate engineer builds the frontend against this API, so the contract is
treated as a product: typed, versioned, documented and released.

Requirement baseline: **SRS-PMTP-001**. See [`docs/requirements/srs-reference.md`](docs/requirements/srs-reference.md).

---

## Quick start

Needs Node 22 LTS, pnpm 10 and Docker.

```bash
git clone https://github.com/officialjwise/property-booking-backend.git
cd property-booking-backend

pnpm bootstrap          # install, build contracts, create .env
pnpm db:up          # Postgres with PostGIS, and Redis
pnpm db:migrate     # build the schema from migrations
pnpm db:seed        # deterministic synthetic data
pnpm dev            # http://localhost:3000
```

Then:

- API: <http://localhost:3000/api/v1/health/ready>
- Docs: <http://localhost:3000/docs>
- OpenAPI: <http://localhost:3000/docs/openapi.json>

No Docker? See [`docs/operations/local-development.md`](docs/operations/local-development.md)
for running Postgres and Redis directly.

## Commands

| Command                 | What it does                                                      |
| ----------------------- | ----------------------------------------------------------------- |
| `pnpm dev`              | Run the API with reload                                           |
| `pnpm verify`           | Format, lint, typecheck, build, all tests. The gate before commit |
| `pnpm test:unit`        | Pure logic, no I/O, about a second                                |
| `pnpm test:integration` | Real Postgres and Redis. Constraints, transactions, concurrency   |
| `pnpm test:e2e`         | The whole app over HTTP                                           |
| `pnpm test:realtime`    | Two processes of the built app sharing Postgres and Redis         |
| `pnpm test:performance` | Latency at 250,000 listings. CI's own job, not part of `verify`   |
| `pnpm test:smoke`       | Shallow checks against a deployed environment                     |
| `pnpm db:fresh`         | Drop and rebuild the schema from migrations                       |
| `pnpm db:revert`        | Roll the last migration back                                      |
| `pnpm docs:api`         | Regenerate the OpenAPI document and Postman collection            |

## For the frontend engineer

Everything you need comes out of a tagged release.

**Types.** Each release publishes `@officialjwise/property-booking-contracts` to GitHub
Packages: enums, error codes, money and date primitives, pagination and header names, with
no runtime dependencies.

```bash
# .npmrc in your project
@officialjwise:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

```bash
pnpm add @officialjwise/property-booking-contracts
```

**The contract.** [`docs/api/openapi.json`](docs/api/openapi.json) is generated from the
implementation and committed, so a contract change shows up in the pull request diff. CI
fails if it drifts.

**Postman.** [`postman/`](postman/) holds a generated collection and environments. Import
the collection and the environment for your target, set `baseUrl`, and run the login
request; the token is captured automatically.

**The three things to know before writing a client:**

1. Every failure uses one envelope. Switch on `error.code`, never on `error.message`.
   Every response carries `X-Correlation-Id`; quote it when reporting a problem.
2. Money is an integer in minor units plus an ISO 4217 code. `{ "amountMinor": 45000,
"currency": "GHS" }` is GHS 450.00. Never parse it as a float.
3. Stay dates are local calendar dates at the property (`2026-12-24`), not instants. Do
   not convert them to the user's time zone.

A major version bump means a breaking contract change, and the release notes say what moved.

## Architecture

A modular monolith on NestJS and PostgreSQL, with a worker role for asynchronous work.

```
apps/api              the application: one deployable, two roles (api, worker)
  src/common          cross-cutting: errors, correlation, clock, idempotency, logging
  src/config          environment schema and typed configuration
  src/infrastructure  database, Redis, provider adapters
  src/modules         domain modules, each reachable only through its public barrel
packages/contracts    shared types, published for clients
docs/                 architecture, engineering standards, phase prompts
postman/              generated collection and environments
infra/                Docker and local service scripts
```

Why a monolith: booking and payment correctness depends on multi-table transactions and
database constraints. Distributing those turns a constraint into a saga, which is how
overselling happens. Module boundaries are enforced in CI, so splitting later stays open.

Further reading: [architecture overview](docs/architecture/overview.md),
[decision records](docs/architecture/adr/), [invariants](docs/architecture/invariants.md).

## The five invariants

These gate every release. Each is a property that must hold at all times, with tests that
prove it rather than a review that asserts it.

| ID    | Invariant                                                                               |
| ----- | --------------------------------------------------------------------------------------- |
| INV-A | Inventory is never double-sold. Enforced by database constraints, not application code. |
| INV-B | Money is server-computed, provider-verified, and recorded in an immutable ledger.       |
| INV-C | Location sharing is consented, task-bounded, revocable, and stops dead on terminate.    |
| INV-D | A visible listing always has live authority behind it: ownership or a valid mandate.    |
| INV-E | No partner reads outside its scope, and no integration is claimed without a contract.   |

Full statements and the evidence each one requires: [`docs/architecture/invariants.md`](docs/architecture/invariants.md).

## Engineering standards

| Document                                                                 | Covers                                        |
| ------------------------------------------------------------------------ | --------------------------------------------- |
| [coding-standards](docs/engineering/coding-standards.md)                 | Module layout, naming, money, time, errors    |
| [rest-api-standards](docs/engineering/rest-api-standards.md)             | Paths, status codes, pagination, idempotency  |
| [live-chat](docs/engineering/live-chat.md)                               | Conversations, and the WebSocket protocol     |
| [database-standards](docs/engineering/database-standards.md)             | Migrations, constraints, indexes, concurrency |
| [testing-strategy](docs/engineering/testing-strategy.md)                 | What belongs in each of the four suites       |
| [git-and-release-workflow](docs/engineering/git-and-release-workflow.md) | Branches, commits, tags, releases, versioning |
| [local-development](docs/operations/local-development.md)                | Running it, with or without Docker            |

## Build phases

The build runs in gated phases. Each has a self-contained prompt in
[`docs/prompts/`](docs/prompts/) naming the requirements it satisfies, the files it
touches, the tests it must produce and the evidence that closes it.

| Phase | Delivers                                                  | Status   |
| ----- | --------------------------------------------------------- | -------- |
| 0     | Workspace, config, errors, audit, outbox, idempotency, CI | Complete |
| 1     | Identity, sessions, MFA, authorization                    | Next     |
| 2     | Organizations, memberships, mandates, verification        | Planned  |
| 3     | Properties, units, listings, media, the publish gate      | Planned  |
| 4     | Search and map                                            | Planned  |
| 5     | Enquiries, leads, viewings, consented tracking            | Planned  |
| 6     | Rate plans, availability, holds, bookings                 | Planned  |
| 7     | Payments, ledger, refunds, reconciliation                 | Planned  |
| 8     | Storefronts, partners, referrals, analytics               | Planned  |

A phase does not start while an earlier phase's invariant lacks evidence.

## Status

Stakeholder-review build. Not deployed, not taking payments, and not integrated with any
third party. Gated features are off by default and listed in `.env.example`.

## Licence

Proprietary. All rights reserved.
