# ADR-0009: Live tracking travels as server-sent events, woken by Postgres notifications

- **Status:** Accepted
- **Date:** 2026-12-03
- **Requirements:** TRK-024, TRK-025, TRK-026, TRK-028, TRK-029, INV-C1 to INV-C7

## Context

ADR-0003 fixes what live tracking may do. A recipient sees the attendee's newest position
as it changes. Authorization is decided again on every join and every message, against
the task, the consent and the expiry as they stand. Every one of the seven causes stops
delivery dead. This record fixes how a position gets from the node that received it to a
recipient whose connection is held by another node. TRK-028 requires this to be correct
across horizontally scaled nodes, and the phase prompt requires two-node tests.

Three facts constrain the choice:

- Redis is never a source of truth here (CLAUDE.md).
- The database is the only thing every node already shares that can say whether a
  session is live.
- A delivery decided on anything other than the database at that moment is exactly the
  connection-time authorization INV-C forbids.

## Options

**WebSockets with a Redis pub/sub adapter.** This is the common shape. It needs a socket
server, a second protocol beside the REST API, and an authentication handshake that is
not the bearer header the rest of the API uses. It would also make Redis carry
positions between nodes. A position published there is delivered to subscribers without
the database being asked, unless every node re-checks anyway. If every node re-checks,
Redis is only a wake-up call, and the database can be that wake-up call.

**Clients poll `GET /tracking-sessions/{id}`.** This is the simplest option, and it is
already correct, because every read is authorized and logged. But a recipient learns of
a revocation only at its next poll. A short interval multiplies reads, and a long one
makes "stops dead" a matter of seconds the client chooses. The read stays available as
the fallback and for clients that cannot hold a stream.

**Server-sent events, woken by Postgres `LISTEN`/`NOTIFY`.** A plain authenticated
`GET` keeps a response open and writes events. A node that records a sample or ends a
session calls `pg_notify('pmtp_tracking', {sessionId, signal})` inside the same
transaction. Postgres delivers the notification to every listening node only at commit.
A node that hears it re-reads the session and decides again before it writes anything.

## Decision

The third option.

1. `GET /api/v1/tracking-sessions/{sessionId}/stream` returns `text/event-stream`, with
   events named `position`, `unavailable` and `terminated`, each carrying a
   `TrackingStreamEvent` as JSON. The bearer token goes in the `Authorization` header as
   on every other request; no token is ever taken from the URL (TRK-029).
2. The stream is served from a plain `@Get` handler that writes the response itself
   (`common/http/event-stream.ts`). It is not served from Nest's `@Sse()`. With a global
   interceptor installed, a rejected `@Sse()` handler answered `200` and sent the error
   as an event: an outsider got a stream where they should have got `404`. Here the
   session is authorized before the first byte, so a refusal is an ordinary error
   response.
3. The notification carries the session id and one word (`sample`, `changed`, `ended`,
   `resync`), never a position, an account or a reason. Each stream re-reads the session in
   its own transaction on every signal, and on a heartbeat every `TRACKING_SWEEP_SECONDS`
   (15 by default). Each read checks that the account is active, the subject is still one
   of the viewing's people, consent is valid, the session has not expired, and nothing has
   ended it. A disclosed position is written to the access log in that transaction.
4. The decision is never cached. ADR-0003 allowed caching it until termination. Re-reading
   costs one small transaction per event per stream and removes a class of stale-cache
   bugs from the most sensitive path in the system.
5. A node whose listening connection drops reconnects with backoff, and tells every open
   stream to re-read. A notification missed meanwhile costs at most a heartbeat's delay.
   It can never cause a stale or unauthorized delivery, because nothing is delivered
   without the re-read.
6. Worker nodes signal and never listen. Only nodes serving streams hold a listening
   connection.

## Consequences

**Good.** One protocol, one authentication path, one authorization path, for reads and
streams alike. The two-node tests run the built artifact twice against one database. They
show a sample on node A reaching a stream on node B in well under the heartbeat. A
revocation on A closes B's stream at once, and reconnects to either node are told the
session ended. Rollbacks never leak, because notifications are transactional. Redis is
not involved.

**Bad.**

- Each open stream holds an HTTP response, and each signal costs a database read per
  stream.
- `NOTIFY` payloads are limited to 8,000 bytes and are not durable. Neither matters with
  a payload of an id and a word and a re-read on reconnect, but they rule out putting
  anything more in the notification.
- Server-sent events are one-way, so a client sends samples as ordinary `POST`s.
- Some proxies buffer `text/event-stream`. The response sets `X-Accel-Buffering: no`,
  and a deployment behind another proxy must be checked.

**Revisit** if open streams per node reach the thousands. Pooled re-reads or a
per-session fan-out on each node would then be worth their complexity. Revisit also if a
client platform cannot hold an event stream, in which case polling the read endpoint is
the supported fallback.
