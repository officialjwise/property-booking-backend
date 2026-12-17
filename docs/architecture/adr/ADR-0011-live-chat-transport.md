# ADR-0011: Live chat travels over a WebSocket that delivers and never writes

- **Status:** Accepted
- **Date:** 2026-12-17
- **Requirements:** MSG-001, MSG-002, MSG-003, MSG-004, MSG-010

## Context

The product owner asked for live chat between a guest and a host over WebSocket.
Conversations existed, for enquiries, as rows read over HTTP: a person saw a reply when
their client asked again.

ADR-0009 chose server-sent events for live tracking, and refused a socket there because
it needs a second protocol and a handshake that is not the bearer header. Chat differs in
two ways. It runs both ways, because each side shows that the other is writing. And it
stays open on every screen of a signed-in person, in browsers whose `EventSource` cannot
send an `Authorization` header and allows six connections to a host.

What ADR-0009 settled still holds. The database is the only thing every node shares.
Redis is never a source of truth. Nothing is delivered on a decision made when the
connection opened.

## Options

**Server-sent events, as tracking has.** It reuses what exists. A browser client must
read the stream with `fetch`, and typing needs a request each time.

**A socket that also sends messages.** One connection does everything. Every message then
has two ways in, and validation, authorization, the contact-detail policy, rate limits
and error codes must be kept the same on both.

**A socket that only delivers.** Messages are written by `POST` as before. The socket
tells the participants, and carries typing, which is never stored.

## Decision

The third option.

1. `GET /api/v1/realtime` upgrades to a WebSocket, served by `ws` on the HTTP server the
   API already runs. Its frames are `RealtimeClientFrame` and `RealtimeServerFrame` in the
   contracts package; `docs/engineering/live-chat.md` is the protocol.
2. The first frame carries the access token. It is never in the URL, where a proxy logs
   it. No cookie authenticates a socket. A browser's origin is held to `CORS_ORIGINS`.
3. A message is stored by `POST /conversations/{conversationId}/messages`, with a
   sequence given under the conversation's row lock. The same transaction calls
   `pg_notify('pmtp_conversations', …)` with ids alone, so no node hears of a message that
   rolled back.
4. Each node reads the message and decides for each of its sockets, then: the session is
   authenticated again, and the conversation's policy asked again. A removed member or a
   revoked session receives nothing more.
5. The sequence is the guarantee, and the socket a convenience. A client that loses it
   asks for what came after the last sequence it has. A node that stopped hearing
   notifications tells its sockets to do the same (`resync`).
6. Live tracking keeps its own stream and broker. Nothing about a position travels on
   this socket.

## Consequences

**Good.** One way to write a message, so one place to validate, mask, limit and refuse
it. A client without a socket still has the whole feature, by polling. The two-node test
runs the built artifact twice and shows each node's messages reaching both, in order.

**Bad.**

- A second protocol, which OpenAPI cannot describe. The contracts package and one
  document carry it instead.
- Each delivery costs one session check for each socket of each participant on the node.
  A conversation has few participants, so this is small, but it grows with the size of an
  organization's team.
- A socket pins a person to one node, and a deployment closes every socket. Clients must
  reconnect with a delay that grows, or they all return in the same second.
- Attaching an upgrade listener means Node no longer ignores other `Upgrade` requests.
  Any that is not for this path is refused.

**Revisit** if one organization has hundreds of members online at once, when checking
each socket for each message would need batching.
