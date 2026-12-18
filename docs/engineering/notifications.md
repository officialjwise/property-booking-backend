# Notifications

What a person is told, and where (MSG-013, MSG-015, MSG-016, MSG-018, MSG-020, MSG-029).

There are two channels: in the app, and email. SMS was withdrawn by CR-002. Push is not
withdrawn (the product owner, 2026-12-18), but it is not built, because no mobile app
exists to receive it. Every notification below is transactional. None is
marketing, and none can be switched off.

## In the app

`GET /api/v1/me/notifications` lists a person's own, newest first; `?unread=true` narrows
it. `GET /me/notifications/unread-count` is the number on the bell: ask for it when a page
opens and about once a minute, because nothing pushes it.

- `PATCH /me/notifications/{notificationId}` with `{ "isRead": true }` marks one, and
  `false` marks it unread again.
- `POST /me/notifications/read-markers` with `{ "lastReadNotificationId": "…" }` marks that
  one and every older one, and answers with how many are left. "Mark all as read" sends the
  newest one shown, so one that arrived since stays unread.

`kind` is the template: the client words it from `kind` and `details`. `subject` says what
it is about, and so which screen it opens. `organizationId` says in which organization.
A client must show an unknown kind as a plain line rather than fail: kinds are added.

| `kind`                  | Told                                        | When                                      | `subject`      | `details`                                         | Email too |
| ----------------------- | ------------------------------------------- | ----------------------------------------- | -------------- | ------------------------------------------------- | --------- |
| `reservation_requested` | the listing organization's front desk       | a guest asks for a stay                   | `booking`      | `reference`, `respondBy`                          | yes       |
| `reservation_amended`   | the front desk                              | a guest moves their dates                 | `booking`      | `reference`, `arrival`, `departure`, `respondBy`¹ | yes       |
| `reservation_accepted`  | the guest                                   | the organization accepts                  | `booking`      | `reference`                                       | yes       |
| `reservation_declined`  | the guest                                   | the organization declines                 | `booking`      | `reference`, `reason`                             | yes       |
| `reservation_expired`   | the guest                                   | nobody answered in time                   | `booking`      | `reference`                                       | yes       |
| `reservation_cancelled` | whoever did not cancel it                   | a requested or accepted stay is cancelled | `booking`      | `reference`, `cancelledBy`²                       | no        |
| `message_received`      | the other side of the conversation          | a message is sent                         | `conversation` | none                                              | no        |
| `enquiry_received`      | the lead's assignee, or else the front desk | a person enquires                         | `lead`         | `listingId`, `conversationId`                     | no        |
| `viewing_requested`     | whoever attends, or else the front desk     | a person asks for a time                  | `viewing`      | `startsAt`                                        | no        |
| `viewing_proposed`      | the person                                  | the organization suggests a time          | `viewing`      | `startsAt`                                        | no        |
| `viewing_confirmed`     | the side that had suggested the time        | the other side agrees                     | `viewing`      | `startsAt`                                        | no        |
| `viewing_cancelled`     | the side that did not cancel                | a viewing is cancelled                    | `viewing`      | `startsAt`, `reason`³                             | no        |
| `security`              | the account's person                        | their credentials or standing change      | `account`      | `notice`⁴                                         | yes       |
| `organization_notice`   | the organization's administrators           | the organization is sent a notice         | `organization` | `notice`⁵                                         | no        |

The front desk is every active member who is an administrator or an agent.

1. `respondBy` only while the stay is still a request.
2. `guest`, `organization` or `platform`.
3. A value of `ViewingCancellationReason`. The free-text note is not repeated.
4. Such as `password_changed`, `authenticator_added` or `platform_role_granted`: the values
   of `SecurityNotice` in `identity-events.ts`. `account_warned` also carries `warningId`
   and `reasonCode`, a value of `ReportReason`; `warning_withdrawn` carries `warningId`.
   The person reads the warning at `GET /me/warnings`, and appeals it by opening a support
   case about it. `impersonation_started` carries `caseId`, `impersonationId` and
   `expiresAt`: support began viewing the site as the person, on that case, with their
   consent.
5. A value of `OrganizationNoticeKind`. What it says is at
   `GET /organizations/{organizationId}/notices`.

### Messages are one notification, not fifty

A conversation has at most one unread `message_received` for each person, however many
messages arrive. Reading the conversation to its end, or answering in it, marks it read. A
message already read in an open chat makes none.

## Rules for whoever adds one

- **The outbox event is written in the transaction that caused it, and an outbox handler
  tells the person** (MSG-016). Call `notify` from the notifications module, in the module
  the event belongs to. The notifications module imports no other domain module.
- **`notify` is safe to repeat.** `user_notifications_once` keeps one for each person and
  event (MSG-015).
- **Register an in-app handler with `registerFirst`** when the same event also sends an
  email. Handlers run in turn and a failure stops the rest, so an email that keeps failing
  must not keep the notification out of the app.
- **Never put a message's words, a name, an address, a credential or a coordinate in
  `details`** (MSG-018). Put an identifier, a date or a code there, and let the screen it
  opens show the rest to whoever may read it.
- A new kind needs the contract, the `user_notifications_kind_valid` constraint in a new
  migration, and a row in the table above.

## Not built

Channel preferences and quiet hours (MSG-017), bounce and complaint handling (MSG-019), and
notifications about offers. An account's notifications are deleted when it is closed. How
long an open account keeps them is for the retention schedule (`[GATE-LEGAL]`).
