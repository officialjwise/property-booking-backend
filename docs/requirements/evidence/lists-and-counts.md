# Lists, counts and one person for staff

Built on 2026-12-18, after phase 8, from sections 1 to 3 of `docs/api/frontend-needs.md`:
the filters, search and sort the dashboards' lists lacked, the counts on their tabs and
badges, and `GET /admin/users/{userId}`. No requirement asks for the filters as such; the
frontend's redesign brief did, and the product owner asked for the slice. Four rows gain
evidence: ANL-019, MSG-005, LEAD-016 and ADM-003. None changes status.

No migration. A contract change, additive: new optional query parameters, two new
endpoints and one new staff read. No existing response gains a field.

## What a list takes now

| Endpoint                                                         | Filters                                                                                           | Search                                 | Sort                                    |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------- | --------------------------------------- |
| `GET /organizations/{id}/bookings`, `GET /me/bookings`           | `status` (several); `arrivalFrom`, `arrivalUntil`, `departureFrom`, `departureUntil`; `listingId` | `query`: a reference's start, or an id | `newest`, `arrival_asc`, `arrival_desc` |
| `GET /organizations/{id}/listings`                               | `status` (several), `intent`, `propertyId`                                                        | `query`: part of the title, or an id   | `newest`, `updated`, `title`            |
| `GET /organizations/{id}/properties`                             |                                                                                                   | `query`: any part of the address       |                                         |
| `GET /organizations/{id}/offers`, `GET /me/offers`               | `status` (several), `listingId`                                                                   |                                        |                                         |
| `GET /me/enquiries`                                              | `listingId`                                                                                       |                                        |                                         |
| `GET /me/viewings`                                               | `status` (several)                                                                                |                                        |                                         |
| `GET /me/conversations`, `GET /organizations/{id}/conversations` | `unread`, `context`, `listingId`                                                                  |                                        |                                         |
| `GET /organizations/{id}/memberships`                            | `role` (several)                                                                                  |                                        |                                         |
| `GET /organizations/{id}/ad-campaigns`                           | `state` (several)                                                                                 |                                        |                                         |

- **Several values** go comma-separated or repeated, and mean any of them. An empty filter
  is no filter, as a form with nothing ticked sends it. An unknown value is `422`, naming
  the field (`ListFilter`, `src/common/validation/list-filter.ts`).
- **A cursor belongs to its sort.** Without `sort` a list is newest first and issues the
  cursor it always did, so a client that never sorts sees no change. An ordered cursor
  carries the order's name and value; under another sort, or tampered with, it is `422`
  before the query is built (`ordered-page.ts`). A value is checked against its type
  there, so a forged date never reaches Postgres as a failing cast.
- **A timestamp sort reads milliseconds.** A cursor carries what JavaScript holds, so a
  timestamp a list sorts by must be written from the application clock. `listings.updated_at`
  is; a column written by `now()` would need the cursor to carry microseconds.
- `GET /organizations/{id}/viewings` keeps its one-valued `status`, so its generated type
  is unchanged.

## The rules a filter shares with what it filters

A filter that disagreed with the field it filters on would show a row under the wrong tab.
Two fields are computed when read, and each filter applies the same rule in SQL:

- **An offer's status** (`offerStatusAt`): an open offer past its expiry is `lapsed` before
  the sweep records it. `whereOfferStatusIn` reads it so. LEAD-016.
- **A conversation's unread count** (`unreadCounts`): messages from the other side past the
  reader's own marker. `UNREAD_BY_READER` is the same rule as a condition. MSG-005.

## The counts

`GET /organizations/{id}/work-counts` and `GET /me/work-counts` (the `dashboards` module,
which owns no table). Each count belongs to the module that owns its rows
(`ReservationCounts`, `ListingCounts`, `LeadCounts`, `ViewingCounts`, `MyNotifications`),
and counts exactly what its list shows, under the permission its list checks, in the
scope its list uses. One snapshot (`REPEATABLE READ`) holds them together. A count the
caller may not list is `null`: platform staff never read an inbox, so theirs is null. An
outsider is told the organization does not exist. Nothing is cached (ANL-019).

## `GET /admin/users/{userId}`

`PeopleDirectory.findOne`: the same roles and the same check as the list (ADM-003), with
when the account last signed in and how many sessions it has open. An unknown id is `404`:
the caller may list every account, so it reveals nothing. Its organizations,
reservations and audit trail are the existing staff lists' `memberId`, `guestUserId` and
`actorId` filters.

## Evidence

- `test/e2e/lists.e2e-spec.ts` (26 tests): every filter, search and sort above, across
  pages with `limit=1`, with no row repeated or dropped; each cursor refusal; each count
  against the list it stands for; another organization's counts all zero (ANL-019); a
  colleague's reply never unread to them, and unread to the guest (MSG-005); a lapsed offer
  under `lapsed` and out of the counts while its row still says `submitted` (LEAD-016);
  the person detail, refused to a non-staff caller (ADM-003).
- `src/common/pagination/ordered-page.spec.ts` (12): the keyset condition, the legacy
  cursor kept, and six refused cursors refused before the builder is touched.
- `src/common/validation/list-filter.spec.ts` (17): comma-separated, repeated, blank and
  repeated values; unknown values; `sort`.

Mutation runs, each restored and the spec green again after:

| Mutation                                      | Result                                                        |
| --------------------------------------------- | ------------------------------------------------------------- |
| The offer filter reads the stored status only | 1 fails: "is lapsed to the status filter and to the counts…"  |
| The unread rule counts the reader's own side  | 1 fails: "never counts a message from the reader's own side…" |
| An ordered cursor accepted under any sort     | 1 fails: "refuses a cursor under another sort…"               |

The second survived the first spec: a message moves its author's own marker, so the guest
and the agent could never see the difference. A colleague can, and the case was added.

## Not built

- `query` on a guest's name in a reservation list, and on the other party's name or the
  listing's title in an inbox: the names live in the identity module and are personal
  data, so each needs its own read and its own check.
- `query` on members; `claimedBy` on the work queues; an age filter on the other queues;
  `query` on the staff lists of partners, promotions and plans; `sort` on lists other
  than reservations and listings.
- "Listings that cannot publish" as a count: `listingsByStatus` serves the tabs, and the
  publish gate's reasons are per listing.
