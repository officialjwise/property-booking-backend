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
APP_ROLE=all             # one container: serve requests AND run the outbox and every job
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

**`APP_ROLE` defaults to `api`, which serves requests and runs no background job.**
The outbox relay, and with it every email, and every scheduled job (expiry,
sweeps, fee billing and lapse, the partner feed sync) run only under `worker` or
`all`. A deployment of one container must set `all`, or a second container must
run as `worker`. Staging ran a day without it before anyone noticed: see "The
first emails, 2026-12-17".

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
90-day trial activated on 2026-12-10, so it expires around **2027-03-10** (this
document first said 2026-03-10, a year early) and the billing account closes with every project in it unless it moves to pay-as-you-go
before then. Decide that before anyone builds against staging, and tell the
frontend engineer either way.

### What staging runs, and why it is behind `main`

**Staging is not running `main`.** A healthy staging box is no evidence that `main`
deploys, migrates or works with the frontend. Update this section with every deploy to
staging.

| As of 2026-12-18  |                                                                                                                                                 |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Staging runs      | `9965537`, dated search (#72), deployed 2026-12-18 12:16 UTC                                                                                    |
| `main` is ahead   | from #74 on: the search budgets, the merge script, this record, the refresh cookie (#77), and the SMS and chargeback answers (#78)              |
| Not applied there | migrations `1797590000000` and every one after it (`RetireSmsConsent`, `SubscriptionUpgradeChargebacks`)                                        |
| Held back because | since #77 the refresh token is a cookie the deployed frontend does not read yet, and a registration that sends `marketingSmsConsent` is refused |
| It may move when  | the frontend refreshes from the `pmtp_refresh` cookie with `credentials: 'include'`, and sends no `marketingSmsConsent` (Part 0b of its brief)  |

**Why it was held until 2026-12-18.** #72 adds `guestName` and `organizationName` to
bookings, and `stayTotal`, `unitsLeft` and `coverPhotoUrl` to search results. Adding a
field is not a breaking change, but the frontend's contract checker refused any field it
did not name. It accepts them since Part 0 of its brief shipped on 2026-12-18 ("Fields the
deployed frontend does not know yet", below, says how to check), and staging moved to
`9965537` the same day. Each of the five was then seen in staging's responses from
outside: on `/published-listings` with and without dates, `/published-listings/{id}/availability`,
`/me/saved-listings`, `/me/bookings`, `/bookings/{id}`, `/organizations/{id}/bookings` and
`/admin/bookings`, every key present, null only where the contract allows it.

**Why it is held now, since #77 and the consent change.** Moving staging to `main` today
would end every frontend session at its first access token: `main` answers a refresh
without the cookie `401 REFRESH_COOKIE_MISSING`. And a registration form that still sends
`marketingSmsConsent`, even `false`, is refused `422`, because unknown fields are
rejected. `docs/releases/v0.9.0.md` lists what the frontend changes.

**What it means:**

- Every merge from #74 on is untried on a server until staging moves. Its first deploy
  will apply every migration since `1797590000000` at once.
- A fix staging needs before then is built from `9965537` plus that fix, on a branch,
  and the archive says which commit it is. It is never `main`.
- To see what staging runs: `curl -s https://api.bytebeaconenterprise.com/api/v1/health/info`
  names the commit. If it is not `main`'s head, this section says why, or it is out of
  date.
- The deploy of 2026-12-18 took a backup first (`pmtp-20261218T121303Z.dump`), kept the
  previous source as `/srv/pmtp/src-89c26b7`, and applied one migration,
  `StayOffers1797580000000`.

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
  Redis. A fourth, Caddy, was added for TLS on 2026-12-16: see "The domain, TLS
  and the frontend's settings" below.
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

It was first run on 2026-12-16; "The first deploy" below records what it got wrong.
Confirm the Ubuntu image family before trusting it:

```bash
gcloud compute images list --filter="family~ubuntu-2404" --uri
```

On 2026-12-16 that listed `ubuntu-2404-noble-amd64-v20261210` in the family the
script names, `ubuntu-2404-lts-amd64`.

**This Mac holds more than one gcloud configuration and account.** Pin the one for
this project on every command, rather than trusting whichever is active:

```bash
export CLOUDSDK_ACTIVE_CONFIG_NAME=pmtp   # daniel@bytebeaconenterprise.com, project pmtp-staging
gcloud config list
```

**The project is in `daniel-org`** (organization `826471558675`). It was created
with no organization, so the console's picker, set to `daniel-org`, did not list it,
and it was moved in on 2026-12-16 with
`gcloud beta projects move pmtp-staging --organization=826471558675`. The
organization's six policies were read first, and none touches what runs here:
protocol forwarding, zonal DNS for new projects, automatic grants to new default
service accounts, two bans on service account keys (none is used), and uniform
bucket access (the bucket has it). After the move, billing, the API, the IAP tunnel
and the VM's writes to the bucket were each checked again.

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

### The first deploy, 2026-12-16: what actually happened

This section was written by running it, not before. Every command below is the one
that worked, and every place the plan above was wrong is said.

**What exists:**

| Resource        | Name and value                                                                                                                              |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Project         | `pmtp-staging` ("PMTP Staging"), in `daniel-org`, billing account `017F0C-788DED-9900A5`                                                    |
| VM              | `pmtp-staging`, `e2-medium`, `europe-west1-b`, Ubuntu 24.04.5 LTS, x86_64                                                                   |
| Address         | `pmtp-staging-ip`, static, **35.195.27.136**; internal 10.132.0.2                                                                           |
| Database disk   | `pmtp-staging-data`, 30 GB balanced, `auto-delete=no`, mounted at **`/mnt/disks/pmtpdata`**                                                 |
| Firewall        | `pmtp-api-web` (80 and 443 from anywhere), `pmtp-api-iap-ssh` (22 from 35.235.240.0/20 only)                                                |
| Bucket          | `gs://pmtp-staging-backups`, `europe-west1`, objects deleted after 14 days                                                                  |
| Image           | `pmtp-api:0.8.0`, built on the VM from the `v0.8.0` tag, 580 MB                                                                             |
| Containers      | `pmtp-staging-api-1`, `pmtp-staging-postgres-1` (`postgis/postgis:16-3.4`), `pmtp-staging-redis-1`; `pmtp-staging-caddy-1` since TLS, below |
| Deploy user     | `deploy`, a system user in the `docker` group; owns `/srv/pmtp`                                                                             |
| Files on the VM | `/srv/pmtp/compose.yml`, `/srv/pmtp/.env` (mode 600), `/srv/pmtp/backup.sh`, `/srv/pmtp/src` (the source)                                   |

#### What the script got wrong

1. **It stopped silently before creating anything.** `gcloud config list --project`
   is not a valid command. Its error went to `/dev/null`, and `set -e` ended the
   script. Fixed: `gcloud config list`.
2. **Port 22 was open to the internet anyway.** A new project's `default` network
   carries `default-allow-ssh` and `default-allow-rdp`, both from `0.0.0.0/0` to
   every instance. While they are enabled, the IAP-only rule restricts nothing. Port
   22 answered from outside for about two minutes after the VM started, with OS Login
   as the only barrier. Fixed: the script now disables both, and port 22 is closed
   from outside.
3. **It names no mount path, and neither did this document.** The disk is at
   `/mnt/disks/pmtpdata`, Google's convention, in `/etc/fstab` by UUID with `nofail`.

The rest ran as written: the address, the disk, the VM, both firewall rules, the
bucket and its lifecycle rule.

#### The commands, in order

Everything on the VM goes through the tunnel; there is no other way in:

```bash
gcloud compute ssh pmtp-staging --zone europe-west1-b --project pmtp-staging --tunnel-through-iap
```

**The data disk:**

```bash
D=/dev/disk/by-id/google-pmtpdata; M=/mnt/disks/pmtpdata
sudo mkfs.ext4 -m 0 -E lazy_itable_init=0,lazy_journal_init=0,discard "$D"
sudo mkdir -p "$M"
echo "UUID=$(sudo blkid -o value -s UUID $D) $M ext4 discard,defaults,nofail 0 2" | sudo tee -a /etc/fstab
sudo mount -a
sudo mkdir -p $M/postgres $M/redis $M/storage $M/backups
sudo chown 1000:1000 $M/storage          # the image's node user writes uploads here
```

**Docker,** from Docker's own apt repository (Docker 29.10.2, Compose v5.8.1 on the
day):

```bash
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo $VERSION_CODENAME) stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo useradd --system --create-home --shell /bin/bash deploy
sudo usermod -aG docker deploy
```

**The source.** The repository is private and the VM holds no GitHub credential, by
design. The source is copied through the tunnel as an archive of the tag:

```bash
# On the Mac
git archive --format=tar.gz -o pmtp-v0.8.0.tar.gz v0.8.0
gcloud compute scp pmtp-v0.8.0.tar.gz pmtp-staging:/tmp/ --zone europe-west1-b --project pmtp-staging --tunnel-through-iap
# On the VM
sudo mkdir -p /srv/pmtp/src && sudo tar -xzf /tmp/pmtp-v0.8.0.tar.gz -C /srv/pmtp/src && sudo chown -R deploy:deploy /srv/pmtp
```

**The image,** built on the VM, never on a Mac:

```bash
cd /srv/pmtp/src
sudo -u deploy docker build --build-arg APP_VERSION=0.8.0 -t pmtp-api:0.8.0 .
```

**The Dockerfile built on its first attempt.** The multi-stage copy,
`pnpm deploy --prod --legacy` and the unresolved `@/` guard all worked. Inside the
image: `dist/main.js` and the migration script present, argon2 hashing with its
prebuilt glibc binding, the contracts package resolving, no unresolved `@/`
require, and the process running as `node`.

**One fault: the image reported version `0.1.0`.** `/health/info` reads
`apps/api/package.json`, which only the release workflow stamps, and the build
context carries no `.git` to read a tag from. Fixed in the Dockerfile:
`--build-arg APP_VERSION=0.8.0` stamps it, and refuses anything that is not
`major.minor.patch`. Without the argument nothing is stamped, as a build from
`main` should be. **A Coolify build needs the same build argument** to report its
version.

**The containers:** `infra/staging/compose.yml`, copied to `/srv/pmtp/compose.yml`.

- Postgres and Redis publish no host port; the API is published on 80.
- Every data mount is a bind into the database disk with `create_host_path: false`.
  If the disk ever fails to mount (`nofail` lets the VM boot without it), Postgres
  refuses to start, rather than Docker creating an empty directory and Postgres
  initialising an empty database on the boot disk.
- Uploads go to `/data/storage` on the disk (`STORAGE_LOCAL_PATH`). The default,
  `.local/storage` under `/app`, is not writable by the image's `node` user.

**The `.env`,** written on the VM by the deploy user under `umask 077`, with each
secret from `openssl rand -hex 32` and never printed. The four long secrets were
checked distinct without showing them. Its variables:

```
APP_IMAGE_TAG=0.8.0          # read by compose.yml
NODE_ENV=development
APP_ROLE=all                 # added 2026-12-17: without it no job and no email ran
PORT=3000
POSTGRES_PASSWORD=           # generated; compose passes it to the Postgres container
DATABASE_URL=postgres://pmtp:<that password>@postgres:5432/pmtp
REDIS_URL=redis://redis:6379
JWT_ACCESS_SECRET=           # four distinct generated secrets
JWT_REFRESH_SECRET=
MFA_ENCRYPTION_KEY=
REFERRAL_SIGNING_SECRET=
MAIL_DRIVER=memory
MALWARE_SCANNER=signature_fake
LOG_LEVEL=info
LOG_PRETTY=false
FEATURE_PAYMENTS=false       # and every other flag production refuses, set false explicitly:
FEATURE_GUEST_PAYMENTS=false
FEATURE_LIVE_TRACKING=false  # NOT true, as the dev-server block above suggests: see below
FEATURE_PARTNER_FEED=false
FEATURE_CHANNEL_SYNC=false
FEATURE_REFERRAL_TRACKING=false
FEATURE_THIRD_PARTY_AD_TRACKING=false
GIT_COMMIT=5d82c054fbf049b614b34107d57bb6384732555d   # so /health/info names the commit
```

Every flag already defaults to `false`. They are written out so that a later change
of default cannot switch one on here. **Live tracking stays off on staging**,
although the dev-server block above turns it on: the product owner's rule for this
host is that no flag production refuses is turned on.

No storage provider, mail provider or geocoding key was needed: storage is
`local`, mail is `memory`, and `GEO_PROVIDER` defaults to `none`.

**Up, and the migrations,** with the production script, before the API starts:

```bash
cd /srv/pmtp
sudo -u deploy docker compose -f compose.yml up -d postgres redis
sudo -u deploy docker compose -f compose.yml run --rm --no-deps api node dist/infrastructure/database/scripts/migrate.js
sudo -u deploy docker compose -f compose.yml up -d api
```

All 42 migrations applied. PostGIS 3.4.3 is installed, so staging takes the same
spatial path as CI.

#### Proof that it works

| Check                                                   | Result                                                                                                                                                                       |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/v1/health/live`, `/ready`, `/info`, from the VM   | 200, 200, 200. `ready` reports `postgres` and `redis` ok                                                                                                                     |
| The same, from outside, at `http://35.195.27.136`       | 200, 200, 200. `info` reports version `0.8.0` and commit `5d82c05…`                                                                                                          |
| `GET /api/v1/published-listings?intent=sale`            | 200, an empty page: the catalogue is empty, and the query runs. An unknown query field answers 422                                                                           |
| Ports 22, 3000, 5432, 6379 from outside                 | All closed. Only 80 answers                                                                                                                                                  |
| `pnpm test:smoke`, with the expected version and commit | 5 of 6. **"Does not expose the API explorer" fails, by design:** staging serves Swagger at `/docs` under `development`. The test is right for production and was not changed |
| A reboot of the VM                                      | The disk mounted, Docker started, all three containers came back, and `ready` answered 200 with a new start time, unprompted                                                 |

#### Backups, and one restore

`infra/staging/backup.sh`, at `/srv/pmtp/backup.sh`, from the deploy user's crontab
at 02:15 UTC (the VM's zone is UTC):

```
15 2 * * * /srv/pmtp/backup.sh >> /srv/pmtp/backup.log 2>&1
```

It writes a custom-format `pg_dump` to `/mnt/disks/pmtpdata/backups`, refuses to
upload a dump that is empty or that `pg_restore` cannot list, and copies it to
`gs://pmtp-staging-backups/postgres/` with the VM's own service account: no key
file. Two things the first run found:

- cron's `PATH` lacks `/snap/bin`, where Google's image installs `gcloud`; the
  script sets its own `PATH`;
- run by hand through `sudo`, it failed at its last step because `find` could not
  read the caller's home directory; the script now starts with `cd /`.

**The restore, done once on 2026-12-16:** the dump was downloaded from the bucket,
not taken from the local copy, and restored with `pg_restore --exit-on-error` into
a scratch database `pmtp_restore_check`, which was then dropped.

- `pg_restore` exited 0.
- 139 tables, and 8,701 rows across all of them, matched the live database exactly.
- Read back from the restore: the latest migration,
  `SubscriptionImmediateUpgrades1797540000000`; the currency `GHS`; the offer
  notice version `placeholder-2026-12`.
- Most of those rows are PostGIS's `spatial_ref_sys` (8,500) and the currency list
  (157): the database holds no application data yet. The restore proves the dump
  and the bucket. It says nothing yet about a large database's restore time.

Uploaded files on `/mnt/disks/pmtpdata/storage` are **not** backed up.

#### Still not done

- **No TLS and no domain** at the first deploy. Decided later the same day: see the
  next section.
- **No seed.** The catalogue is empty. The seed publishes its credentials in
  `local-development.md`, and the URL is public, so seeding is a deliberate choice,
  not a default.
- **The VM runs as the Compute Engine default service account,** which holds
  `roles/editor` on the whole project (checked on 2026-12-16). Its access scope limits the VM
  to Cloud Storage read and write, which the backup needs. A dedicated service account
  holding only `roles/storage.objectAdmin` on the bucket would be tighter.
- **No budget alert could be confirmed.** Listing budgets needs the Billing Budget
  API, which is not enabled, and a budget is set in the console in any case.
- **No log shipping, metrics or alerting**, as on the VPS.
- **Updating the API** is: a new archive through the tunnel, `docker build` with the
  new `APP_VERSION`, `APP_IMAGE_TAG` and `GIT_COMMIT` changed in `.env`, the migration
  command, then `docker compose up -d api`.

### The domain, TLS and the frontend's settings, 2026-12-16

Three decisions the product owner made after the first deploy had started:

1. **The API is served at `api.bytebeaconenterprise.com`, over TLS.** The frontend
   is served over HTTPS from Vercel, and a browser refuses an HTTPS page's call to
   plain HTTP, so a bare address is useless to it.
2. **Email goes through Resend. SMS is cancelled entirely.**
3. **`CORS_ORIGINS` and `WEB_APP_URL` are set,** both needed before the frontend can
   talk to staging.

#### TLS with Caddy

Caddy is the fourth container (`infra/staging/compose.yml`,
`infra/staging/Caddyfile`). It obtains and renews the certificate itself, redirects
HTTP to HTTPS, and proxies to `api:3000`. **It is now the only container with host
ports, 80 and 443.** The API lost its `80:3000`. Certificates live on the database
disk, in `/mnt/disks/pmtpdata/caddy`, so a recreated container does not ask the
certificate authority again. The domain comes from `API_DOMAIN` in `.env`. HTTP/3
is switched off, because the firewall opens TCP only.

Caddy also closes a hole the first deploy had. The API trusts exactly one proxy
hop (`trust proxy 1` in `create-app.ts`), so with no proxy in front, a client could
send its own `X-Forwarded-For` and pick the address that rate limits and sign-in
lockouts are keyed on. Caddy replaces that header with the address it saw.

**The order matters, because the certificate challenge cannot succeed until the
name resolves to the VM.** The VM, its static address and the firewall already
exist, so:

1. Add an `A` record: `api.bytebeaconenterprise.com` → **35.195.27.136**. The
   domain's DNS is at Hostinger (its nameservers are `*.dns-parking.com`). This is
   the product owner's step.
2. Check it from outside: `dig +short A api.bytebeaconenterprise.com` answers
   `35.195.27.136`.
3. Only then, on the VM: create `/mnt/disks/pmtpdata/caddy/data` and `.../config`,
   copy `compose.yml` and `Caddyfile` to `/srv/pmtp`, add
   `API_DOMAIN=api.bytebeaconenterprise.com` to `.env`, and
   `docker compose -f compose.yml up -d`. The API is recreated without its port, and
   Caddy takes 80 and 443.
4. Prove it: `https://api.bytebeaconenterprise.com/api/v1/health/ready` and `/info`
   from outside, the certificate's issuer and dates, `http://` redirecting to
   `https://`, the CORS preflight below over HTTPS, and nothing answering on the
   bare address's port 80 but Caddy.

**Done on 2026-12-16,** once the product owner had added the record:

- The record answered `35.195.27.136` from 1.1.1.1 and 8.8.8.8.
- `compose.yml` and `Caddyfile` were copied to `/srv/pmtp`; the old compose file is
  kept beside them as `compose.yml.before-caddy`. `API_DOMAIN` was added to `.env`,
  and `docker compose -f compose.yml up -d` recreated the API without its port and
  started Caddy.
- Caddy obtained the certificate on its first attempt, within 25 seconds.

| Check, from outside                                                          | Result                                                                                        |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `https://api.bytebeaconenterprise.com/api/v1/health/live`, `/ready`, `/info` | 200, 200, 200, over HTTP/2. `info` reports `0.8.0` and commit `5d82c05…`                      |
| The certificate                                                              | `CN=api.bytebeaconenterprise.com`, Let's Encrypt `YE1`, until 2027-03-16; verifies, TLS 1.3   |
| `http://api.bytebeaconenterprise.com/…`                                      | 308 to the same path over `https://`                                                          |
| The CORS preflight over HTTPS                                                | The two listed origins echoed; an unrelated origin not                                        |
| Ports 22, 3000, 5432, 6379 and Caddy's admin port 2019                       | All closed. Only 80 and 443 answer, both Caddy                                                |
| A client's own `X-Forwarded-For`                                             | Ignored: four requests with four invented addresses drew down one rate-limit budget, not four |
| `pnpm test:smoke` against `https://api.bytebeaconenterprise.com`             | 5 of 6, the same as over plain HTTP: only "does not expose the API explorer" fails, by design |

One trap: a machine that looked the name up before the record existed caches the
"no such name" answer for a while. `curl --resolve
api.bytebeaconenterprise.com:443:35.195.27.136` tests the real certificate
meanwhile.

The bare address now answers port 80 with Caddy's redirect, and port 443 not at
all, because no certificate names it. **The API's address for anyone is
`https://api.bytebeaconenterprise.com`.**

#### CORS_ORIGINS and WEB_APP_URL

Both are in the VM's `.env`. The frontend moved to its own domain on 2026-12-17, and the
API was recreated with:

```
CORS_ORIGINS=https://bytebeaconenterprise.com,https://abode-kappa.vercel.app,http://localhost:5173
WEB_APP_URL=https://bytebeaconenterprise.com
```

`www.bytebeaconenterprise.com` redirects to the bare domain, so it is not listed. **Changing
either setting restarts the API, and for about ten seconds every call fails.** The frontend
shows that as "Could not reach Abode", the same message as a CORS refusal.

`WEB_APP_URL` is the frontend's address, not the API's: emailed verification and
password reset links point at it.

A preflight (`OPTIONS`, with `POST`, `content-type` and `idempotency-key`) from
outside:

| Origin                                 | `Access-Control-Allow-Origin`            |
| -------------------------------------- | ---------------------------------------- |
| `https://bytebeaconenterprise.com`     | echoed, with `Allow-Credentials: true`   |
| `https://abode-kappa.vercel.app`       | echoed, with `Allow-Credentials: true`   |
| `http://localhost:5173`                | echoed, with `Allow-Credentials: true`   |
| an invented `*.vercel.app` preview URL | absent: the browser refuses the response |
| an unrelated origin                    | absent                                   |

**A preview pattern is supported, in one narrow form.** `CORS_ORIGINS` is a
comma-separated list. An entry without `*` is an exact origin and matches exactly.
An entry with `*` is compiled by `apps/api/src/config/cors-origins.ts` to an
anchored regular expression, and the API refuses to boot on one that breaks
these rules:

- `https://host[:port]` only, with no path;
- `*` in the leftmost host label only, standing for letters, digits and dashes,
  never a dot;
- that label keeps fixed text beside the `*` (`https://abode-*-team.vercel.app`),
  unless three or more labels follow it (`https://*.preview.example.com`). So
  `https://*.vercel.app` is refused.

The API answers a matching origin with `Allow-Credentials: true`, so a pattern
trusts every site it matches as much as the frontend. **Under `vercel.app`,
anyone can create a project whose preview URL fits a pattern** such as
`abode-*-team.vercel.app`, by choosing its name. A preview domain the team
owns (`*.preview.bytebeaconenterprise.com`) has no such gap, and is preferred
where the Vercel plan allows it.

**Staging trusts `https://*.preview.bytebeaconenterprise.com`, since 2026-12-18.** The
product owner chose a preview domain he owns over a `vercel.app` pattern, because nobody
else can create a name under it. The line is now:

```
CORS_ORIGINS=https://bytebeaconenterprise.com,https://abode-kappa.vercel.app,http://localhost:5173,https://*.preview.bytebeaconenterprise.com
```

| Origin, preflight from outside after the change                | `Access-Control-Allow-Origin` |
| -------------------------------------------------------------- | ----------------------------- |
| `https://abode-git-main-acme.preview.bytebeaconenterprise.com` | echoed                        |
| `https://bytebeaconenterprise.com`                             | echoed                        |
| an invented `*.vercel.app` preview                             | absent                        |
| `https://x.preview.bytebeaconenterprise.com.evil.example`      | absent                        |

- **It matches one label** before `.preview.bytebeaconenterprise.com`, never two, never the
  domain itself. `cors-origins.spec.ts` pins exactly this entry.
- **No `vercel.app` pattern is set,** on purpose.
- **Not yet confirmed:** that the frontend's previews are served under this domain. That
  needs a preview deployment suffix set in Vercel, which is the frontend engineer's and the
  product owner's to set up. Until then no preview matches, and the browser refuses
  previews, as before. When it is live, he confirms the exact host shape; one label before
  the suffix needs no change here.
- **Previews under this domain are same-site with the API,** so the refresh cookie works
  there too. A `vercel.app` preview would be cross-site and could not refresh.

#### Mail through Resend

On 2026-12-16 no Resend adapter existed. It is built now. It sits behind the
existing `EmailSender` port as a third driver, `MAIL_DRIVER=resend`, beside
`log` and `memory`:

- **No SDK.** `ResendEmailSender` makes one `POST /emails` with `fetch`. No
  provider type exists outside that file, and none in `domain/` or
  `application/`.
- **Idempotency.** Every message carries its outbox event's id in Resend's
  `Idempotency-Key` header, so a redelivered event sends one email within
  Resend's window (MSG-015).
- **Failures.** Every failure throws, so the relay retries it and in time marks
  it dead. A failure names the HTTP status and Resend's error code. It never
  names the address, the body, the key, or Resend's error message, which can
  quote the address.
- **Tests.** The adapter is tested against a deterministic fake of Resend's API
  (`resend-email-sender.spec.ts`). The port's fake for every other test is still
  `memory`.
- **Where each driver runs.** Local development keeps `log`, CI keeps `memory`,
  and staging alone has `resend`.
- **Settings.** `RESEND_API_KEY` is a secret. `MAIL_FROM` is the sender. The
  schema refuses `resend` without a key, with the `.env.example` placeholder, or
  with the example sender, in every environment.

**Every email is HTML and plain text,** rendered from one description of the
message (`email-html.ts`, `email-templates.ts`), and built as email, not as a
web page:

- inline styles and nested presentation tables;
- no stylesheet, class, web font, image or remote resource;
- the button is a coloured table cell, and its link is also printed as text, so
  the message reads the same with images blocked;
- everything a person wrote is escaped, a host's decline reason included.

It covers the emails that exist today, and invents none:

- email verification, password reset and the existing-account notice;
- the account-closed notice and the twelve security notices;
- the five reservation emails;
- the two that only the dormant guest-payment and payout paths send.

**Resend's click tracking must stay off for this domain.** It rewrites every link
through Resend's own address, and the one-time token is in the link. The first
emails arrived with their links untouched.

**On the VM,** in `/srv/pmtp/.env` (mode 600, owned by `deploy`):

```
MAIL_DRIVER=resend
MAIL_FROM="Abode <no-reply@bytebeaconenterprise.com>"
RESEND_API_KEY=              # the product owner's, entered by them through a silent prompt
```

The product owner wrote the key without it passing through a transcript:

```
gcloud --configuration=pmtp compute ssh pmtp-staging --zone europe-west1-b --project pmtp-staging --tunnel-through-iap --command 'read -rs -p "Resend API key: " K && echo && printf "RESEND_API_KEY=%s\n" "$K" | sudo -u deploy tee -a /srv/pmtp/.env >/dev/null && unset K && sudo -u deploy grep -c "^RESEND_API_KEY=" /srv/pmtp/.env' -- -t
```

The first run left the line twice. The two were compared by length and digest,
never printed, found identical, and one was removed. The `.env` from before the
change is kept beside it as `.env.before-resend`, mode 600.

#### The first emails, 2026-12-17

**The first registration sent nothing, because no background job had ever run on
staging.** `APP_ROLE` defaults to `api`, which serves requests only. The outbox
relay, and every scheduled job, run under `worker` or `all`. The first deploy's
`.env` did not set it, and neither did this document, so from 2026-12-16 nothing
left the outbox, and no expiry, sweep or billing job ran. Staging is one
container, so it is `APP_ROLE=all` now. The listing above, and the Coolify one,
say so.

Once it was set, the queued event was delivered at the first attempt. The proof,
through `https://api.bytebeaconenterprise.com`, against a real inbox read through
its own mail client:

| Step                                                      | Result                                                                                                                                                   |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Register a plus-address of a real Gmail inbox             | 202. Resend accepted the email and reported it `delivered`. It arrived in the inbox, not spam, from "Abode"                                              |
| The verification email                                    | HTML and plain text both present. The link was `https://abode-kappa.vercel.app/verify-email#token=…`: the frontend, token in the fragment, not rewritten |
| `POST /auth/email-verifications` with that token          | 204. Signing in with the chosen password: 201                                                                                                            |
| `POST /auth/password-resets`                              | 202. "Reset your password" arrived in the inbox                                                                                                          |
| `POST /auth/password-resets/confirmations` with its token | 204. The old password: 401. The new one: 201. The same link again: 422                                                                                   |
| The security notice "Your password was reset"             | Sent and `delivered` by Resend                                                                                                                           |
| Close the account (`DELETE /me`)                          | 204. The address was erased, and "Your account was closed" was sent and `delivered`                                                                      |

Every outbox event is `delivered`.

**Two things the inbox showed:**

- **Two notices were not visible in the inbox.** The security notice and the
  closure notice were delivered by Resend, but did not appear in the inbox as
  read through the connector, which cannot see spam. A new sending domain with
  security-alert wording is the likeliest cause. The domain is authenticated:
  DKIM at `resend._domainkey`, the return path at `send`, and DMARC `p=none`.
  Reputation builds with sending.
- **The preview line repeated the first sentence.** A mail client fills its
  preview from the hidden preview text and runs on into the body. The preview
  text is now padded with invisible characters.

**Left on staging:** one account in `pending_verification`, from a first attempt
whose inbox could not be read. Its link expired unused. It can only be removed by
verifying and closing it, or by hand.

When Resend went in, one of the two reasons staging runs `NODE_ENV=development`
went away. The other, `MALWARE_SCANNER=signature_fake`, stands, because no
scanner is contracted. So staging stays on `development`, and every production
refusal stays inactive there.

#### SMS

Withdrawn by CR-002 (`docs/specs/SRS-PMTP-001-CR-002.md`, baseline 1.2). Email is
the channel for everything. The unused `SMS_DRIVER` setting is removed from the
schema and `.env.example`. The `marketing_sms` consent option is retired from the
contract in v0.9.0 (the product owner, 2026-12-18): registration refuses
`marketingSmsConsent`, and the database refuses a new grant. The `phone` field stays:
it is a contact detail, not an SMS channel. Push is not withdrawn; it is not built,
because no mobile app exists to receive it.

---

### Seed data on staging

Staging holds the seed's synthetic world, so the frontend has accounts for every role, a
listing of each intent and a reservation in each state.
`docs/operations/local-development.md` ("Seed data") says what the seed builds. It runs
inside the API image, as a one-off container beside the running one, and builds the world
through a copy of the application in its own process:

```bash
# once: a directory the image's user (node, uid 1000) can write, and nobody else can read
sudo install -d -o 1000 -g 1000 -m 700 /srv/pmtp/seed

cd /srv/pmtp && sudo -u deploy docker compose -p pmtp-staging run --rm --no-deps \
  -v /srv/pmtp/seed:/seed api \
  node dist/infrastructure/database/seeds/run-seed.js \
  --credentials /seed/credentials.json --public-url https://api.bytebeaconenterprise.com
```

- **The credentials are generated on the first run** and kept in
  `/srv/pmtp/seed/credentials.json`, mode 600. `accounts.md` beside it is the account list
  for the product owner, with the passwords. Neither is printed, committed or put in a
  ticket. Re-runs read the credentials back, so the passwords people use keep working.
- **The image carries the photographs,** beside the seed's own code. Nothing is fetched.
- **Run it again after the requested reservation expires,** a day after the last run, to
  have a request waiting again. A run makes nothing twice.
- **If someone accepts the seed's waiting request,** the next run asks for the first free
  week after those nights. Before 2026-12-17 it asked for the same nights and failed with
  `409 UNIT_UNAVAILABLE`, which is how staging's first run after `951399e` stopped at the
  reservations step.
- Every seeded address is a Resend test recipient (`delivered+pmtp-…@resend.dev`). Resend
  accepts and drops the mail. The sends count against the account's quota: a run sends a
  handful.

### Fields the deployed frontend does not know yet, 2026-12-17

The frontend checks each response against its own copy of the contract. Until 2026-12-18
it refused any field that copy did not name, so a field added to a response it already
read broke that screen, although adding a field is not a breaking change. Part 0 of its
brief changed that, and staging took the dated search (#72) the same day.

**To check the deployed bundle:** the index page loads a chunk (`useAsync-*.js` on
2026-12-18) that imports `contractCheck-*.js` and calls `createContractCheck`. It is
lenient when that call passes ``unknownFields:`allow` ``, and strict without it. Do not
look for `additionalProperties:()=>!1`: that string is in the validator library's own
meta-schema, and is in the bundle either way, so it alone never showed the checker strict.
This record said otherwise until 2026-12-18.

### pgAdmin, 2026-12-17

The product owner can look through staging's database in a browser.

**To open it:** double-click `infra/staging/open-pgadmin.command` in Finder, or run it. It
opens `http://localhost:5050` through a tunnel that lasts as long as its window. Sign in
with `admin@bytebeaconenterprise.com` and the password. The database is under
"Property booking", "Staging (read-only)", and asks for no password of its own.

- **It is not on the public internet.** It listens on the VM's loopback, and the tunnel goes
  through IAP, so it needs a Google account with access to the project as well as the
  pgAdmin password. No DNS record, firewall rule or Caddy route names it.
- **It can only read.** It signs in as `pmtp_viewer`, which holds `pg_read_all_data` and
  nothing else. The API's own role, `pmtp`, is a superuser, and could get past the triggers
  and constraints that hold the invariants. Never register `pmtp` in pgAdmin.
- **It can read everything,** password hashes and personal data included.
- Both passwords were generated on the VM, in `/srv/pmtp/pgadmin/`, mode 600.

Setting it up on a new host, once `compose.yml` is in `/srv/pmtp` and
`infra/staging/pgadmin/servers.json` has been copied to `/tmp`:

```bash
cd /srv/pmtp
sudo install -d -o 5050 -g deploy -m 700 pgadmin     # 5050 is the image's user
sudo install -o 5050 -g deploy -m 600 /tmp/servers.json pgadmin/servers.json

DBPW=$(openssl rand -hex 24)
sudo sh -c 'umask 077; openssl rand -hex 12 | tr -d "\n" > /srv/pmtp/pgadmin/password'
printf 'postgres:5432:*:pmtp_viewer:%s\n' "$DBPW" | sudo sh -c 'umask 077; cat > /srv/pmtp/pgadmin/pgpass'
sudo chown 5050:deploy pgadmin/password pgadmin/pgpass

sudo docker exec -i pmtp-staging-postgres-1 psql -U pmtp -d pmtp -v ON_ERROR_STOP=1 -q <<SQL
CREATE ROLE pmtp_viewer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 10 PASSWORD '$DBPW';
GRANT pg_read_all_data TO pmtp_viewer;
ALTER ROLE pmtp_viewer SET default_transaction_read_only = on;
ALTER ROLE pmtp_viewer SET statement_timeout = '60s';
SQL
unset DBPW

sudo -u deploy docker compose -p pmtp-staging --profile tools up -d pgadmin
```

- The `tools` profile keeps pgAdmin out of a plain `docker compose up -d`.
- pgAdmin reads `/srv/pmtp/pgadmin/` on its first start only. After changing a file there,
  remove the container and the `pmtp-staging_pgadmin` volume, and start it again. The volume
  holds only pgAdmin's own settings and saved queries.
- A database restored into a new Postgres has no `pmtp_viewer`: roles are not in the backup.

**Checked on 2026-12-17:** a wrong password is refused; the right one opens the `pmtp`
database as `pmtp_viewer`; reading `listings` works; a delete and a `CREATE TABLE` inside an
explicit read-write transaction both answer "permission denied"; and only Caddy and SSH
listen on the VM's public interface, with SSH closed by the firewall to all but IAP.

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
