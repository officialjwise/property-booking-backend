# Architecture overview

## The shape of the problem

Four products share one supply catalogue, one identity model and one trust model:

1. **Discovery** of property for sale, long-term rent, land and commercial space.
2. **Short-stay booking**, where dated inventory is sold and money moves.
3. **Viewings**, where a person physically travels to a property and their location is
   shared with consent.
4. **Distribution**, where agencies and contracted partners advertise and refer.

Only the second transacts online. That asymmetry shapes everything: the booking and
payment path carries almost all the correctness risk, so it gets the database
constraints, the serialization and the concurrency tests, while discovery and enquiry are
comparatively ordinary CRUD with a hard authorization boundary.

## One deployable, two roles

A modular monolith on NestJS, deployed as one image that runs in either role:

| Role     | Does                                                        |
| -------- | ----------------------------------------------------------- |
| `api`    | Serves HTTP and realtime. Scales with request load          |
| `worker` | Drains the outbox, runs retention purges and scheduled jobs |

`APP_ROLE` selects it. The relay checks the role and returns immediately in `api` mode,
so the two scale independently without a second codebase or a second deployment pipeline.

**Why not microservices.** Booking correctness depends on writing an allocation, a
booking row, an audit entry and an outbox event in one transaction, with a database
constraint refusing an overlap. Split those across services and the constraint becomes a
saga with compensations, which is how overselling happens. Module boundaries are enforced
in CI, so extracting a service later is a refactor rather than a rewrite. ADR-0001.

## Module map

```
┌─────────────────────────────────────────────────────────────┐
│ Govern      identity, sessions, authorization, organizations │
│             memberships, mandates, verification, moderation  │
├─────────────────────────────────────────────────────────────┤
│ Catalogue   properties, units, listings, revisions, media    │
│             search, map                                      │
├─────────────────────────────────────────────────────────────┤
│ Engage      enquiries, leads, offers, viewings, assignment   │
│             tracking, messaging, notifications, reviews      │
├─────────────────────────────────────────────────────────────┤
│ Transact    rate plans, availability, allocation, quotes     │
│             holds, bookings, payments, ledger, payouts       │
└─────────────────────────────────────────────────────────────┘
       cross-cutting: audit · outbox · idempotency · clock
```

Govern is built first because every later authorization decision rests on it. Transact is
built last within the launch scope because it is hardest to retrofit correctly and its
commercial dependency, the merchant agreement, runs in parallel.

A module is reachable only through `src/modules/<name>/public.ts`, enforced by ESLint.
Inside, dependencies point inward: `api` → `application` → `domain`, with
`infrastructure` implementing ports declared in `domain`.

## Request path

```
HTTP
 → correlation middleware        assigns the id everything else is tagged with
 → throttler guard               per-surface rate limits
 → auth guard                    establishes identity in the request context
 → validation pipe               DTO, unknown fields rejected
 → idempotency interceptor       claims the key, or replays the stored response
 → controller                    parse, delegate, serialise
 → use-case                      authorize, decide, persist in one transaction
 → repository / adapters
 ← serialiser                    allowlist, never an entity
 ← exception filter              one typed envelope for every failure
```

The correlation id is held in `AsyncLocalStorage`, so a log line written deep inside a
use-case carries it without being passed one.

## Data and consistency

PostgreSQL is the only source of truth. Redis holds caches, rate limit counters and
queues, and never money or inventory: losing Redis degrades throughput and defers
background work, it does not make the system wrong.

Three mechanisms carry the weight:

**Database-anchored serialization.** An exclusion constraint over unit and date range for
single units, an atomic conditional decrement for pooled ones. The constraint holds under
any application bug and any deployment topology. INV-A, ADR-0002.

**An immutable ledger.** Double-entry postings that balance at write time, corrections by
compensating entry, reconciliation against the provider's own settlement report. Every
monetary figure shown anywhere is derived from the ledger, never from booking rows.
INV-B, ADR-0004.

**A transactional outbox.** A domain event is written in the same transaction as the state
change that produced it, then delivered at least once by the relay. Nothing visible
outside the system happens before its transaction commits, and nothing committed is lost.
PLT-006.

## Cross-cutting services

| Service     | Guarantee                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Audit       | Append-only, enforced by a trigger that refuses UPDATE and DELETE                                                                     |
| Outbox      | At-least-once delivery, with backoff and a dead letter after eight attempts; a row marked `eraseOnDelivery` is deleted once delivered |
| Idempotency | One effect per key, per endpoint, per caller, arbitrated by a unique index                                                            |
| Clock       | Injected everywhere, so expiry is tested in a millisecond rather than waited                                                          |

## External dependencies

Every provider sits behind a port with at least two implementations: the real one and a
deterministic fake used by tests and local development. No provider SDK type appears in
`domain` or `application`.

| Port             | Launch implementation                 | Gate       |
| ---------------- | ------------------------------------- | ---------- |
| Payment provider | Deterministic sandbox                 | `GATE-PSP` |
| Maps, geocoding  | None. Administrative area search only | Commercial |
| Object storage   | Local filesystem                      | —          |
| Email, SMS       | Log driver                            | —          |
| Virus scanning   | Fail-closed stub                      | —          |

The test suite requires no third-party credential. That is deliberate: a suite that needs
a network and an API key is a suite that gets skipped.

## Degradation

| Lost             | Behaviour                                                               |
| ---------------- | ----------------------------------------------------------------------- |
| Redis            | Browsing, booking management and payments work. Background work defers  |
| Maps provider    | Search falls back to administrative area. Map tiles unavailable         |
| Email or SMS     | Queued in the outbox and delivered when the provider returns            |
| Payment provider | No new payments, with a clear message. In-flight bookings reconcile     |
| PostGIS          | Geo search uses bounding box plus great-circle over numeric coordinates |
| Postgres         | Readiness fails and the instance leaves rotation. Nothing is faked      |

## Security posture

- Authorization is enforced in the use-case against the action and the resource. A route
  decorator alone is never sufficient, and every identifier route has a negative test.
- Organization scoping is applied in the data access layer, not in controllers.
- Secrets come from a manager, never a repository. `.env.example` holds placeholders.
- A redaction layer sits between the application and every log sink, so no credential,
  token, document or coordinate reaches a log however carelessly a call site is written.
- Staff roles require MFA without exception, and money movement requires two people.

## What is deliberately not here

Escrow or custody of client funds. Mortgage, lending or insurance. Scraping or
republishing any third party's listings. Two-way synchronization with an external
marketplace, which is gated on an agreement that does not exist. Any claim of an
integration that is not contracted, credentialled and tested. See INV-E and the SRS
scope section.
