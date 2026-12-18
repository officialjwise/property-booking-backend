# What the frontend's pages need that the contract does not serve

Recorded on 2026-12-18, when the frontend's redesign brief asked for search, filters, sort
and breadcrumbs on every list and inner page, and full control for a super administrator.
Each item names the page that needs it and, where one exists, the requirement it belongs
to. An item no requirement asks for is a contract addition for the product owner to
confirm first (CHG-001).

**Built since, later on 2026-12-18** (after v0.9.0): most of sections 1 to 3. What each list
takes now, and what is still missing, is in
`docs/requirements/evidence/lists-and-counts.md`; the tables below mark each row.

The frontend has been told to build no control the API cannot serve, and to keep its own
list of anything further in its repository (`docs/api-needs.md`). When an item here
ships, say so in the release note, and the frontend switches the control on.

## 1. Filters, search and sort on lists

Of the 72 collection endpoints, 21 take anything beyond `cursor` and `limit`, and one,
`GET /published-listings`, takes a `sort`. A cursor page is not the whole list, so the
frontend cannot filter one in the browser without hiding rows that exist on later pages.
Each row below is a tab or a control left off its page until the parameter exists.

**Built:** reservations (both), the organization's listings and properties, offers (both),
the guest's enquiries (`listingId`: an enquiry has no status of its own) and viewings,
inboxes (`unread`, `context`, `listingId`), members (`role`) and campaigns (`state`).
**Still missing:** a reservation's guest name and an inbox's names and titles as `query`,
`query` on members, every queue's `claimedBy` and age filter, the staff lists' `query`,
and `sort` beyond reservations and listings.

| Endpoint                                                                  | Page                                                                                                            | Needs                                                                                                                                                          |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /organizations/{id}/bookings`                                        | The host's Reservations tabs (To answer, Upcoming, In stay, Past, Cancelled); arrivals and departures this week | `status`, several at once; `arrivalFrom`, `arrivalUntil`, `departureFrom`, `departureUntil`; `listingId`; `query` (reference or guest name); `sort` by arrival |
| `GET /me/bookings`                                                        | The guest's Trips tabs                                                                                          | `status`, several at once; `arrivalFrom`, `arrivalUntil`                                                                                                       |
| `GET /organizations/{id}/listings`                                        | Listings tabs (Live, In review, Draft, Paused, Ended)                                                           | `status`, `intent`, `propertyId`, `query` (title)                                                                                                              |
| `GET /organizations/{id}/properties`                                      | Properties                                                                                                      | `query`                                                                                                                                                        |
| `GET /organizations/{id}/offers`                                          | Offers by listing                                                                                               | `listingId`, `status`                                                                                                                                          |
| `GET /me/offers`, `/me/enquiries`, `/me/viewings`                         | The guest's lists                                                                                               | `status`                                                                                                                                                       |
| `GET /me/conversations`, `/organizations/{id}/conversations`              | Inboxes                                                                                                         | `unread`; `query` on the other party's name and the listing's title, never on message text                                                                     |
| `GET /organizations/{id}/memberships`                                     | Team                                                                                                            | `role`, `query`                                                                                                                                                |
| `GET /organizations/{id}/ad-campaigns`                                    | Advertising                                                                                                     | `status`                                                                                                                                                       |
| `GET /verification-queue`, `/moderation-queue`, `/listing-reviews`        | "My cases", "Mine in progress"                                                                                  | `claimedBy` (`me` or `nobody`). Each item carries its claim, so a page can mark mine, but not list only mine                                                   |
| `GET /moderation-appeals`, `/storefront-reviews`, `/reconciliation-items` | Their queues                                                                                                    | An age filter; `claimedBy` where an item is claimable                                                                                                          |
| `GET /admin/partners`, `/admin/search-promotions`, `/subscription-plans`  | Staff lists                                                                                                     | `query`; `active` for promotions                                                                                                                               |
| Every staff and organization list                                         | Column sorting                                                                                                  | `sort`, at least by creation and by the date the list is about. Each has one fixed order today                                                                 |

Queue targets and their breaches (ADM-010) would add a "breached" filter to each queue.

## 2. Counts for tabs and the sidebar

A cursor page carries no total, by design. Tabs and the sidebar's count beside anything
waiting need numbers. Staff have `GET /admin/overview`, and everyone has
`GET /me/notifications/unread-count`. An organization and a guest have nothing else.

- **`GET /organizations/{id}/work-counts`**: reservations to answer, unread conversations,
  new leads, viewings to confirm, offers to answer, listings that cannot publish.
- **`GET /me/work-counts`**: requests waiting for a host, unread conversations, offers and
  viewings to answer.

Each figure may be capped (shown as "99+") to stay cheap, and must answer only for what
the caller may see.

**Built**, uncapped and exact, with reservations and listings by status for the tabs. A
count the caller may not list is `null`. "Listings that cannot publish" is not a count:
the publish gate's reasons are per listing.

## 3. Breadcrumbs and detail pages

A breadcrumb names each level, and a reload or a shared link must rebuild it. Every level
has a detail read that names it (`organizations/{id}`, `properties/{id}`, `units/{id}`,
`listings/{id}`, `bookings/{id}`, `leads/{id}`, `viewings/{id}`, `offers/{id}`,
`conversations/{id}`), except one:

- **A person, for staff.** There is no `GET /admin/users/{userId}`. Staff open a person
  from the list's row; a reload or a link has nothing to read, and the frontend finds the
  person again with `admin/users?query=`. Needed: one account as staff see it, with its
  status, staff roles, whether two-step verification is on, its organizations, and when
  it was created and last signed in. The same roles as `GET /admin/users`.
  **Built:** `GET /admin/users/{userId}`, with `lastSignedInAt` and `openSessions`. Its
  organizations are `GET /admin/organizations?memberId=`.

## 4. The super administrator's full control

A super administrator is one account that holds every staff role (ADM-001), and the seed
builds one. The brief gives it every action any staff role has, from one sidebar. What it
still cannot do is missing from the API, not hidden by the frontend:

| Control                                                        | Requirement                        | Today                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read one person (section 3)                                    | none                               | **Built:** `GET /admin/users/{userId}`                                                                                                                                                                                                                                                                                                                                                                                                             |
| Reset someone's two-step verification                          | ACC-030; ACC-025, ADM-002          | **Built**, by two people, each with a fresh step-up: one asks (`POST /admin/users/{userId}/mfa-resets`), a different administrator completes it having checked who the person is (`POST /admin/mfa-resets/{resetId}/approvals`). The account is told at every step. Never a staff account or one's own                                                                                                                                             |
| End someone's sessions without suspending them                 | ACC-021                            | Suspension ends every session; there is no lighter action                                                                                                                                                                                                                                                                                                                                                                                          |
| Warn, restrict a capability, withdraw a listing                | ADM-019                            | **Withdrawing is built:** `POST /moderation-takedowns` takes published content down at once, with a reason code, appealable as any decision. **Warning is built:** `POST /admin/users/{userId}/warnings`, appealed by a support case. Restricting a capability is not built                                                                                                                                                                        |
| Correct an organization's or a listing's details               | none                               | Staff change nothing an organization owns, except suspending, closing and its commercial terms                                                                                                                                                                                                                                                                                                                                                     |
| Support cases                                                  | ADM-024                            | **Built:** `POST /support-cases`, `GET /me/support-cases`, and the queue at `GET` and `PATCH /admin/support-cases`. The requester never sees notes, assignments or who on staff did anything. Nobody is notified of a reply yet                                                                                                                                                                                                                    |
| View the product as a user                                     | ADM-025 to ADM-027                 | **Built:** consent on the case (`POST`, `GET`, `DELETE /support-cases/{caseId}/impersonation-consent`), a start with a reason and a fresh step-up (`POST /support-cases/{caseId}/impersonations`), a read-only token whose every response carries `X-Impersonation-Id`, and `DELETE /impersonations/{id}`. Not built: ADM-027's fraud exception                                                                                                    |
| Change settings without a deployment, versioned and revertible | ADM-028, ADM-029, ADM-032          | **Built** for seven operational settings: `GET /admin/settings`, `POST /admin/settings/{key}/changes` (step-up) with a value, `followEnvironment` or `restoresChangeId`, and a reason. A money, retention or legal compliance setting waits for a second administrator at `GET /admin/setting-changes?state=pending`, who approves (step-up) or refuses it. Rate limits, risk thresholds and the other retention periods are still the environment |
| Feature switches                                               | ADM-030, ADM-031                   | **Built:** `GET /admin/feature-flags` lists every `FEATURE_*` with its gate and whether production refuses it. The partner feed, channel sync and referral tracking each have a switch that turns them off, never on; turning a feature on is still the deployment's                                                                                                                                                                               |
| Risk scores and rules                                          | ADM-012 to ADM-016                 | Not built                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Bulk actions                                                   | ADM-011                            | Not built                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Disable dormant staff accounts                                 | ADM-006                            | Not built                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Staff and operational dashboards, exports                      | ANL-017, ANL-018, ANL-021, ANL-022 | Not built                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Export a person's data                                         | ACC-035, NFR-037                   | No endpoint, a gap carried since phase 1                                                                                                                                                                                                                                                                                                                                                                                                           |

**What full control never includes,** however many roles one account holds: acting on
one's own account, organization or booking (ADM-007, `in-progress`), reading a
conversation's text as support, or switching on in production a feature its gate holds
back.

## 5. Found while checking

- **ACC-024's row was out of date.** It said no surface authenticates by cookie; since
  #77 the refresh does. Its defence is `SameSite=Strict` on a host-only cookie limited to
  `/api/v1/auth`. The route checks neither `Origin` nor `Sec-Fetch-Site`, so nothing in
  the API itself refuses a cross-site refresh, and no test shows one refused. The row is
  `in-progress`.
