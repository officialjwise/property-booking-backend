# Live chat

For whoever builds a client. The types are in the contracts package: `REALTIME_PATH`,
`RealtimeClientFrame`, `RealtimeServerFrame`, `RealtimeCloseCode`. ADR-0011 says why it
is shaped this way.

**Messages are written and read over HTTP. The socket only tells you sooner.** A client
that never opens it has the whole feature, by polling.

## Over HTTP

| Call                                                | Use                                                               |
| --------------------------------------------------- | ----------------------------------------------------------------- |
| `POST /bookings/{bookingId}/conversations`          | The conversation about a booking. Asking again gives the same one |
| `GET /me/conversations`                             | The inbox of a guest or a person who enquired                     |
| `GET /organizations/{organizationId}/conversations` | The inbox of an organization's members                            |
| `GET /conversations/{id}/messages?order=desc`       | Open a chat at its latest messages, and page back                 |
| `GET /conversations/{id}/messages?afterSequence=`   | What came after the last message you have                         |
| `POST /conversations/{id}/messages`                 | Send                                                              |
| `POST /conversations/{id}/read-markers`             | Read up to a message                                              |

Every message has a `sequence`, given by the server: 1, 2, 3, with no gaps in a
conversation. Order by it, never by `sentAt`.

## Over the socket

Connect to `wss://<api host>/api/v1/realtime`. A browser must be on an origin the API
allows (`CORS_ORIGINS`); otherwise the connection is refused with a 403.

1. Within ten seconds, send `{"type":"authenticate","accessToken":"…"}`. Never put the
   token in the URL.
2. Receive `{"type":"ready","expiresAt":"…"}`.
3. Before `expiresAt`, refresh the token over HTTP and send `authenticate` again on the
   same socket. It must be the same account.

| You receive                                         | Do                                                                                                                         |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `{"type":"message","message":{…}}`                  | Add it by `id`, ordered by `sequence`. Your own messages arrive too, on every device. If the sequence skips, fetch the gap |
| `{"type":"typing","conversationId":"…","side":"…"}` | Show it for about five seconds                                                                                             |
| `{"type":"resync"}`                                 | Fetch each open conversation with `afterSequence`                                                                          |
| `{"type":"error","code":"…"}`                       | The last frame you sent was refused. The socket stays open                                                                 |
| A `type` you do not know                            | Ignore it                                                                                                                  |

To show that the person is writing, send `{"type":"typing","conversationId":"…"}` at most
once every few seconds. The server drops any sooner than two seconds after the last.

## When it closes

| Code   | Meaning                                                            | Do                                                    |
| ------ | ------------------------------------------------------------------ | ----------------------------------------------------- |
| `4401` | The token expired, or the session or account ended                 | Refresh, then reconnect; if refreshing fails, sign in |
| `4408` | No `authenticate` in ten seconds                                   | Fix the client                                        |
| `4429` | More than ten sockets for the account, or 30 frames in ten seconds | Wait a minute                                         |
| `4400` | A frame that is not one of the two above                           | Fix the client                                        |
| Other  | A restart or a lost network                                        | Reconnect after 1, 2, 4, up to 30 seconds             |

After every reconnection, fetch each open conversation with `afterSequence`.

## Who hears what

A conversation has two sides: the person who enquired or booked, and the organization
that listed the property. Every member of the organization can read it; its
administrators and agents can write. No member of the platform's staff can read it.
This is decided again for every message, so a person removed from an organization stops
hearing at once on a socket they still hold.

Contact details are masked or warned about by the market's policy, as `contactCheck`
says when a message is sent, until a booking is accepted. After that the two sides have a
stay to arrange, and they are left alone.
