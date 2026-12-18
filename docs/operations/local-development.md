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

## Apple Silicon

`pnpm db:up` prints this on an M-series Mac:

```
The requested image's platform (linux/amd64) does not match the detected
host platform (linux/arm64/v8)
```

It is a warning, not an error. The `postgis/postgis` images are published for
amd64 only, so Docker runs the container under Rosetta emulation. Everything
works. It is slower, most noticeably on the first boot while `initdb` runs and
on large test suites.

Two ways out, both trade something:

| Option                              | What you get                      | What you give up   |
| ----------------------------------- | --------------------------------- | ------------------ |
| Leave it                            | PostGIS locally, same image as CI | Emulation overhead |
| `POSTGRES_IMAGE=postgres:16-alpine` | Native arm64, noticeably faster   | No PostGIS locally |

The second option is viable because the geo layer probes for PostGIS at startup
and falls back to the canonical `numeric` latitude and longitude path when the
extension is absent, which is the whole point of ADR-0005. Distance queries run
the fallback strategy instead of the GIST one. CI still runs the PostGIS image,
so the strategy parity test covers both paths on every push.

There are community multi-arch rebuilds of the PostGIS images. I have not
verified any specific tag, so if you want PostGIS natively, check the digest and
the Postgres version yourself before trusting one with your dev database.

Set the override in `.env`, which Compose reads automatically:

```bash
echo 'POSTGRES_IMAGE=postgres:16-alpine' >> .env
pnpm db:down && pnpm db:up && pnpm db:migrate && pnpm db:seed
```

Switching images means a different volume is not created for you; the old one
still holds the old cluster. `pnpm db:reset` wipes it if the two disagree.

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

## Seed data

`pnpm db:seed` builds a small synthetic world, enough for every screen the frontend has:

- **Ten accounts**, at fixed identifiers: a guest, a host (administrator of an owner
  organization), an agency administrator who is also its licensed agent, one account for
  each staff role, and one that holds every staff role. The roles are separate by design
  (ADM-001), so a person who runs the whole platform is given all of them. Staff sign in
  with two-step verification.
- **Two organizations**, both verified and active: the host's, and the agency.
- **Properties** the host owns in Accra, Aburi, Cape Coast and Kumasi, each with its
  ownership verified, and mandates to the agency over those it lists. `seed-catalogue.ts`
  is the list.
- **Fifteen published listings, at least two of each intent:** the host's short stays, and
  the agency's sales, long lets and offices. Search, the map and the agency's storefront
  (`/storefronts/harbour-lane-realty`) return them. Each has two to four photographs, kept
  in `seeds/photos/` and public domain; the `README.md` there names every source.
- **Bookable short stays:** each has a rate plan, a flexible cancellation policy, and the
  next 180 nights open. Five are of a unit with a `capacity` above one, so that many guests
  can book the same nights. The garden cottage has one, so the second guest is refused.
- **One left:** one of the two Osu one-bedroom apartments is reserved for a week, two weeks
  after the seed runs.
- **An exchange of messages** about the guest's accepted reservation, and three listings on
  the guest's shortlist.
- **The guest's reservations of the cottage:** one the host accepted, one she declined, and one
  waiting for her answer. That one expires after the response window
  (`RESERVATION_RESPONSE_HOURS`), and the next run makes a new request. From the second
  day, every state the frontend renders is there, `expired` included.
- **A stay whose nights are taken moves a week later,** up to twelve weeks, and the run
  fails only past that. On a shared server people book the cottage too, and the host may
  accept the request the seed left, which takes its nights for good.

Everything is built through the API, by the account a person would use, in a copy of the
application the seed runs in its own process. So every gate, guard and rule applies, and
nothing is written behind a use-case's back.

**Run it again whenever you like.** Organizations, properties, listings and reservations
can never be deleted, so a run finds each thing by what names it (a legal name, an
address, a title), and only does what is missing or unfinished. Accounts are put back as
seeded: password, authenticator, status, and exactly their staff roles. The world's
identifiers are the API's. They stay the same across runs on one database, but differ
between databases.

**Credentials are generated, never committed.** The first run writes them to
`apps/api/.local/seed/credentials.json`, which git ignores, mode 600, and every later run
reads them back. Beside it, `accounts.md` lists each account with its password, and each
staff account with its authenticator link and recovery codes. `--credentials <file>` puts
both elsewhere. Delete the file to have new credentials generated.

Every seeded address is one of Resend's test recipients, `delivered+pmtp-…@resend.dev`.
Locally, mail is written to `apps/api/.local/mail/`. On a server that sends through
Resend, the provider accepts and drops it, so no notice reaches anyone. The names are
invented. The seed refuses to run with `NODE_ENV=production`.

Signing in as staff answers `202` with a challenge: send the six digits from the app, or a
recovery code, to `POST /api/v1/auth/mfa-verifications`. Staff routes then work for
fifteen minutes on that access token.

## Tests

```bash
pnpm test:unit          # ~1s, no services needed
pnpm test:integration   # needs Postgres and Redis
pnpm test:e2e           # needs Postgres and Redis
pnpm test:realtime      # needs Postgres, Redis and a build: starts dist/main.js twice
pnpm test:smoke         # needs SMOKE_BASE_URL, otherwise skips
pnpm test:performance   # 250,000 listings, minutes; not in verify, CI runs it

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

### `pnpm db:migrate` fails with `read ECONNRESET`

Postgres accepted the TCP connection before it had finished starting up. This
was a real bug in `db:up`, which used to return as soon as the containers were
created rather than when they were ready. `db:up` now passes `--wait`, so
Compose blocks on the healthchecks. If you still see it, the container is
probably still running `initdb` past the 180 second timeout, which happens on a
slow first boot under emulation. Check with:

```bash
docker compose ps
docker compose logs postgres | tail -30
```

Wait for `database system is ready to accept connections`, then re-run the
migration.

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
