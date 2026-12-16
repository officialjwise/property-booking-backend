# Deployment

Coolify on a Hostinger VPS. This document covers the **development server** only.
Staging and production come later and will not run with the fakes this one uses.

## What the server runs

| Resource   | How                                                |
| ---------- | -------------------------------------------------- |
| PostgreSQL | A Coolify-managed database, so it gets backups     |
| Redis      | A Coolify-managed database                         |
| The API    | A Coolify application built from this `Dockerfile` |

Redis is **not** a cache for query results. It carries sign-in throttling,
per-route rate limits and the health check only. Search latency comes from
indexes, not from caching, which is why the 177 ms figure in
`evidence/phase-04-search.md` holds on a cold instance. `CLAUDE.md` forbids Redis
as a source of truth for money or inventory, and nothing here breaks that.

## Use a PostGIS image for Postgres

Coolify's default PostgreSQL image has no PostGIS. The application probes for it
and falls back to the canonical `numeric` latitude and longitude path, per
ADR-0005, so it runs either way. But CI runs PostGIS, and a dev server that
silently takes the other branch is a dev server that does not reproduce CI.

When creating the database in Coolify, set the image to `postgis/postgis:16-3.4`.

Then create the extensions once, from Coolify's terminal on the database:

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS postgis;
```

The first migration creates the first three itself and attempts PostGIS inside an
exception block, so this is belt and braces rather than strictly required.

## NODE_ENV is `development` on this server, deliberately

Not an oversight. The environment schema refuses `MAIL_DRIVER=memory` and
`MALWARE_SCANNER=signature_fake` when `NODE_ENV=production`, and this server
needs both: no mail provider and no malware scanner are contracted. Setting
`NODE_ENV=production` here would stop the container booting, with a clear error
naming the variable.

It also means Swagger is served at `/docs`, which is useful for the frontend.

**So treat the URL as semi-public.** The seed creates accounts whose credentials
are written down in `local-development.md`, Swagger is open, and the fake scanner
approves anything matching a test signature. Put nothing real on this server.

Two more things are allowed here that production refuses:

- Offers show the **placeholder** acceptance wording (`placeholder-2026-12`). It
  is marked as a placeholder in its own text and was never reviewed by counsel.
- Live tracking may be switched on with `FEATURE_LIVE_TRACKING=true`, so the
  frontend can build the viewing journey against it. Positions sent to this
  server are whatever a tester sends. Never share a real person's location with it.

## Application settings in Coolify

- **Build pack:** Dockerfile
- **Dockerfile location:** `/Dockerfile`
- **Port:** `3000`
- **Health check path:** `/api/v1/health/ready`

`/health/ready` reports the database and Redis individually and answers `503` when
either is unreachable, so Coolify will not route to a container that cannot serve.
`/health/live` answers without touching them, for liveness.

### Pre-deployment command

```
node dist/infrastructure/database/scripts/migrate.js
```

Migrations run from compiled JavaScript, not `ts-node`, because `ts-node` is a
development dependency and is not in the image. That is what `migration:run:prod`
is for; the pre-deployment command runs the same file directly.

Migrations are forward-only. Coolify will roll a container back; it will not roll a
migration back, so a bad migration is corrected by writing another.

### Environment variables

`.env.example` carries all 103 variables with their defaults and is the list to
read. What follows is only the ones with no default, or whose default is a
placeholder the schema refuses: supply these deliberately, and leave the rest
alone unless you have a reason.

Generate each secret with `openssl rand -hex 32`. The two JWT secrets must differ;
the schema refuses them equal.

```
NODE_ENV=development
PORT=3000
DATABASE_URL=            # from the Coolify Postgres resource, internal hostname
REDIS_URL=               # from the Coolify Redis resource, internal hostname
JWT_ACCESS_SECRET=
JWT_REFRESH_SECRET=      # must differ from the access secret
MFA_ENCRYPTION_KEY=
REFERRAL_SIGNING_SECRET=  # a fourth distinct 48-byte random string
S3_ENDPOINT=
S3_REGION=
S3_BUCKET_PRIVATE=
S3_BUCKET_PUBLIC=
S3_ACCESS_KEY_ID=
S3_SECRET_ACCESS_KEY=
GEO_API_KEY=
CONTACT_DISCLOSURE_POINTS=
CONTACT_TEXT_POLICIES=
WEB_APP_URL=             # where the frontend runs, used in emailed links
MAIL_DRIVER=memory
MALWARE_SCANNER=signature_fake
FEATURE_LIVE_TRACKING=true   # synthetic data only; production refuses it
LOG_LEVEL=info
LOG_PRETTY=false
```

Use Coolify's internal hostnames for the database and Redis, not the public IP, so
neither is exposed beyond the Docker network.

`.env.example` is the full list. Anything omitted takes its schema default, and
anything required and missing stops the boot with a message naming it rather than
failing later in a confusing way.

## Seeding the dev server

```
node dist/infrastructure/database/seeds/run-seed.js
```

The seed refuses to run unless `NODE_ENV` is `development` or `test`, so it cannot
be run against a future production server by accident.

## What is not set up

- No staging or production environment.
- No CI deployment. Coolify deploys on push if you connect the repository, or on
  demand. Nothing in this repository triggers a deploy.
- No TLS configuration here: Coolify's proxy issues the certificate.
- No log shipping, metrics or alerting.
- No automated database backup verification. Coolify takes backups; nobody has
  restored one, so that is untested.

## Before this shape goes to production

- A real mail provider, and `MAIL_DRIVER` off `memory`.
- A contracted malware scanner, and `MALWARE_SCANNER` off `signature_fake`.
- `NODE_ENV=production`, which the schema then holds to a stricter standard:
  TLS on the database, no pretty logging, no Swagger, distinct secrets, and no
  sandbox payment provider with payments enabled.
- Counsel's offer-acceptance wording (LEAD-018). Add it as a new version through
  `POST /api/v1/admin/offer-acceptance-notices`, then name that version in
  `OFFER_ACCEPTANCE_NOTICE_VERSION`. In production the schema refuses any version
  whose name begins `placeholder`. That includes the default, which applies when
  the variable is unset.
- Counsel's storefront content standard (ADS-006, `[GATE-LEGAL]`): the rules on
  claims about price, yield, guaranteed return and legal status, and the phrases
  screened out of a storefront's text. Add it as a new version through
  `POST /api/v1/admin/storefront-content-standards`, then name that version in
  `STOREFRONT_CONTENT_STANDARD_VERSION`. In production the schema refuses any
  version whose name begins `placeholder`, including the default.
- `FEATURE_LIVE_TRACKING` stays off until the data protection impact assessment is
  signed off. The schema refuses it in production. Lifting that refusal is a
  deliberate code change to `apps/api/src/config/env.schema.ts`, made once the
  assessment exists, not a setting.
- `FEATURE_THIRD_PARTY_AD_TRACKING` stays off (ADS-019, `[GATE-DPIA]`). No
  third-party advertising network, tracker or pixel is built behind it, and the
  schema refuses it in production until a privacy assessment is completed and a
  lawful basis recorded. Lifting that refusal is a code change, as above.
- Advertising is billed through the payment provider, so no campaign can be
  started while `FEATURE_PAYMENTS` is off (`ADVERTISING_BILLING_OFF`).
- Subscriptions are billed through the payment provider too, so nobody can
  subscribe while `FEATURE_PAYMENTS` is off (`SUBSCRIPTION_BILLING_OFF`), and
  every organization holds the baseline entitlements: no promoted placement, so
  no advertising either. A subscription never touches a listing's visibility.
- `SUBSCRIPTION_BASELINE_STAFF_SEATS` is unset: staff seats are unlimited, as
  before subscriptions. Setting it limits every organization without a
  subscription, removes nobody, and stops new invitations past it; with
  payments off, nobody can buy more. Set it only with that in view.
- `FEATURE_PARTNER_FEED` and `FEATURE_CHANNEL_SYNC` stay off (`[GATE-PARTNER]`).
  The schema refuses both in production. The feed waits on a signed partner
  agreement and on the database role for partner reads that ADR-0008's revisit
  owes. Channel sync has nothing built behind it, and no adapter is configured.
  Lifting either refusal is a code change, as above.
- `PARTNER_FEED_SYNC_SECONDS` (300) is the stated bound within which a
  withdrawal reaches a partner's feed as a delete, plus the length of a sync
  run (PRT-011). A partner reading in between already sees the delete.
- `PARTNER_CREDENTIAL_OVERLAP_HOURS` (24) is how long a partner credential keeps
  working after its replacement is issued (PRT-003).
- The partner access log is never purged until the audit period is set
  (`[GATE-LEGAL]`).
- A restore tested from an actual backup.

---

## Staging on Google Cloud

Dev and staging run on Google Cloud; production stays on the VPS. The credit is a
90-day trial activated on 2026-12-10, so it expires around 2026-03-10 and the
billing account closes with every project in it unless it moves to pay-as-you-go
before then. Decide that before anyone builds against staging, and tell the
frontend engineer either way.

### One VM, not Cloud Run

Cloud Run scales to zero. This API is not a request-response service alone: the
outbox, the lead sweep, the listing expiry, fee billing and lapse, the partner feed
sync and the tracking sweeps are background jobs in the same process, and live
tracking is a server-sent event stream that a scaled-to-zero instance drops. On
Cloud Run those stop without failing, which is worse than failing.

One VM running the same three containers as production also keeps staging and
production alike, so a problem found on one reproduces on the other. That is worth
more here than any managed service.

### Shape

- `e2-medium`, two shared vCPUs and 4 GB, Ubuntu 24.04 LTS, in one region near
  the users. If dev joins the same box, `e2-standard-2`.
- A 30 GB balanced persistent disk for the boot volume, and **a second persistent
  disk mounted for the Postgres data directory**, so rebuilding the VM or the
  container does not take the database with it.
- Three containers on one Docker network: the API, `postgis/postgis:16-3.4`, and
  Redis.
- **Postgres and Redis publish no host port.** They are reachable only on the
  Docker network. The firewall opens 80 and 443 for the API and nothing else.
- SSH through Google's IAP tunnel rather than a public port 22.

No VPC connector. That exists so Cloud Run can reach private resources, and there
is no Cloud Run here.

### Create it with a script, not Terraform

One environment does not pay for Terraform. A short shell script of `gcloud`
commands creating the VM, the data disk, the firewall rule and the bucket is
easier to read, easier to rerun, and easy to replace with Terraform later if dev,
staging and production ever need to be kept in step.

The script is `docs/operations/create-staging-vm.sh`. It creates the address, the
database disk, the VM, two firewall rules and the backup bucket, and nothing else: it
installs no software, writes no `.env` and holds no secret. Every step is safe to run
again, since anything that already exists is left alone.

It has not been run yet. Confirm the Ubuntu image family before trusting it:

```bash
gcloud compute images list --filter="family~ubuntu-2404" --uri
```

### Secrets

The same rule as the VPS: nothing in the repository, nothing in the script. A
`.env` written on the VM, owned by the deploy user, mode `600`. Generate the four
long secrets on the machine that writes the file, never in a terminal that is being
recorded or shared:

```
JWT_ACCESS_SECRET, JWT_REFRESH_SECRET, MFA_ENCRYPTION_KEY, REFERRAL_SIGNING_SECRET
```

All four must differ. The schema refuses a shared access and refresh secret, and
refuses an MFA key that matches a JWT secret.

### Backups

A nightly `pg_dump` from cron, copied to a Cloud Storage bucket in the same region,
with a lifecycle rule deleting objects after 14 days. Storage for a staging
database is pennies a month.

**Then restore it once, into a scratch database, and read a row.** An untested
backup is not a backup, and this is the cheapest moment to find out the dump was
empty.

### NODE_ENV on staging

`development`, for the same reason as the VPS: no mail provider and no malware
scanner are contracted, and the schema refuses `MAIL_DRIVER=memory` and
`MALWARE_SCANNER=signature_fake` under `production`.

That means Swagger is served, the seed's credentials are published in
`local-development.md`, and every production refusal listed above is inactive.
**Treat the staging URL as semi-public, put no real personal data on it, and do not
read a passing staging deploy as evidence that production will boot.** The whole
point of those refusals is that they fire under `NODE_ENV=production`, which
staging never sets.

### The first deploy is a debugging session

`Dockerfile` has never been built. The multi-stage build, the
`pnpm deploy --prod --legacy` step and the check that `dist` carries no unresolved
`@/` imports are all written and unproven. Do the first build on dev, not on
staging, and expect to fix it rather than to deploy it.

---

## Runbook: doing the deployment from a local machine

This section is written to be executed by a Claude Code session running **on the
machine that holds the VPS SSH key and can reach Coolify**. Nothing in this
repository can reach the server, and no session should pretend otherwise.

### Secrets

The Coolify API token and the server's SSH key belong to the machine, not to this
repository.

- Read the token from an environment variable the operator sets in the shell for
  that session. Never write it into a file here, never pass it on a command line
  that lands in shell history, never echo it, and never put it in a commit, a
  pull request or a log.
- If a token is needed and absent, stop and ask for it. Do not invent one and do
  not proceed without it.
- The same applies to the generated application secrets. Generate them, paste them
  into Coolify, and leave no copy in the working tree. `.env` is gitignored but
  this repository has a secret scan for a reason.

### Create the resources by hand the first time

Use the Coolify interface, with the settings listed earlier in this document. Do
not drive the first setup through the API.

The reason is not caution about the API; it is that this is a one-time action with
about a dozen settings, several of which are selections rather than values. The
interface shows what it has understood. A script that creates a project, two
databases and an application is worth writing when it will run more than once,
and this will not.

**Before calling any Coolify API endpoint, read Coolify's own API documentation
for the version running on the server.** Do not write endpoint paths from memory.
The instance publishes its own reference, and the routes have changed between
releases.

Once the application exists, the only call worth automating is the deploy
trigger, which Coolify also exposes as a webhook.

### Verify the deployment, do not trust the green tick

Coolify reporting a successful deploy means the container started. It does not
mean the application works. Four phases of this project passed CI while
`node dist/main.js` could not run at all, so check the thing itself:

```bash
BASE=https://<the application's URL>

curl -fsS "$BASE/api/v1/health/live"
curl -fsS "$BASE/api/v1/health/ready" | jq
curl -fsS "$BASE/api/v1/health/info" | jq
```

`/health/ready` must report `"status":"ok"` with both `postgres` and `redis` `ok`.
If either is unreachable it answers `503`, which means the environment variables
point somewhere wrong, usually the public host instead of Coolify's internal one.

`/health/info` reports the version. It will say `0.1.0` until the deploy is built
from a tagged commit, because the version is read from the stamped
`package.json`. That is expected on a dev server built from `main`.

Then run the smoke suite against it, which exists for exactly this:

```bash
SMOKE_BASE_URL="$BASE" pnpm test:smoke
```

It skips itself when `SMOKE_BASE_URL` is unset, so an absent variable looks like
a pass. Confirm it actually ran tests rather than reporting nothing.

### If the build fails

The likely causes, in order:

1. **`pnpm install --frozen-lockfile` fails.** The lockfile and a manifest
   disagree. Run `pnpm install` locally, commit the lockfile, push.
2. **`argon2` compiles from source and runs out of time or memory.** It should
   use the prebuilt `linux-x64-glibc` binding. If the base image was changed to
   Alpine it will compile instead, which is why the Dockerfile uses Debian.
3. **The build fails on unresolved `@/` requires.** That guard is deliberate.
   `tsc-alias` did not run, so check the `build` script in
   `apps/api/package.json`.
4. **The container starts and exits.** Read the logs: the environment schema
   names the variable it is unhappy about. `NODE_ENV=production` with
   `MAIL_DRIVER=memory` or `MALWARE_SCANNER=signature_fake` is the common one on
   a dev server.

### What not to do

- Do not run migrations by hand over SSH when the pre-deployment command exists.
- Do not edit a shipped migration to fix a bad one. Write another.
- Do not set `NODE_ENV=production` on this server to make it feel more real. The
  schema will refuse to boot, correctly.
- Do not seed or import anything containing real personal data. Swagger is open
  on this server and the seeded credentials are published in
  `local-development.md`.
