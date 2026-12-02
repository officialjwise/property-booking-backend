# Local development

## With Docker, which is the normal path

```bash
pnpm bootstrap      # install, build contracts, create .env from the example
pnpm db:up      # Postgres with PostGIS, and Redis
pnpm db:migrate
pnpm db:seed
pnpm dev
```

- API: <http://localhost:3000/api/v1/health/ready>
- Docs: <http://localhost:3000/docs>
- OpenAPI: <http://localhost:3000/docs/openapi.json>

The Postgres container creates `pmtp_dev` and `pmtp_test` and enables `postgis`,
`btree_gist`, `pg_trgm` and `pgcrypto` on first start. If you had a container before
these were added, remove the volume and let it rebuild:

```bash
docker compose down -v && pnpm db:up
```

## Without Docker

Everything works against a locally installed Postgres 16 and Redis. PostGIS is optional:
the geo layer falls back to numeric coordinates with a bounding box and great-circle
query, and a parity test keeps the two paths honest. See ADR-0005.

```bash
bash infra/local/start-services.sh   # starts Postgres and Redis under ./.local
pnpm db:fresh
pnpm db:seed
pnpm dev

bash infra/local/stop-services.sh
```

The script creates a cluster under `.local/pgdata`, listens on 127.0.0.1 only, and never
touches a system-wide Postgres you may already run.

## Environment

`.env` is created from `.env.example` by `pnpm bootstrap` and is never committed. Every key is
validated at boot; a missing or malformed one fails startup with a message naming it
rather than a stack trace.

Generate real secrets even locally:

```bash
openssl rand -base64 48
```

Gated features are off by default and listed at the bottom of `.env.example`. Turning one
on locally is fine; turning one on in an environment with real personal data is a gate
decision, not an engineering one.

## Tests

```bash
pnpm test:unit          # ~1s, no services needed
pnpm test:integration   # needs Postgres and Redis
pnpm test:e2e           # needs Postgres and Redis
pnpm test:smoke         # needs SMOKE_BASE_URL, otherwise skips

pnpm verify             # everything. The gate before any commit
```

Integration and end-to-end suites use a **separate database**, derived from
`DATABASE_URL` by replacing a trailing `_dev` with `_test`. You cannot truncate your own
development data by running tests, and `TEST_DATABASE_URL` overrides the derivation if
you want to be explicit.

Each run drops the test schema and re-applies every migration, so the migration path is
proven on every run rather than assumed.

## Working on the API contract

```bash
pnpm docs:api   # regenerates docs/api/openapi.json and the Postman collection
```

Both are committed. CI regenerates them and fails if they drift, because the frontend
reads them from the repository. Run this after any route, DTO or response change.

Generation boots the real module graph, so it needs a reachable database. That is
deliberate: a document generated from a different graph describes a different API.

## Useful queries

```sql
-- outbox backlog
SELECT status, count(*), min(created_at) FROM outbox_events GROUP BY status;

-- what a correlation id did
SELECT occurred_at, action, target_type, target_id
  FROM audit_events WHERE correlation_id = '...' ORDER BY occurred_at;

-- idempotency keys still in flight
SELECT * FROM idempotency_records WHERE status = 'in_progress';

-- is PostGIS present in this database?
SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis');
```

## Troubleshooting

**Startup fails listing environment variables.** That is the schema doing its job. The
message names every problem at once, not just the first.

**`database "pmtp_dev_test" does not exist`.** Create it, or set `TEST_DATABASE_URL`. The
Docker image creates `pmtp_test` on first start.

**Tests pass locally and fail in CI.** CI runs with PostGIS present and your machine may
not have it. Run the geo parity test specifically.

**A migration fails halfway.** `pnpm db:fresh` rebuilds from scratch. If it fails there
too, the migration is wrong, which is the point of running it on a fresh database.

**The outbox relay is not delivering.** It only runs in the `worker` or `all` role. Set
`APP_ROLE=all` locally, or run `pnpm dev:worker` alongside the API.

**Port 3000 is taken.** Set `PORT` in `.env`.
