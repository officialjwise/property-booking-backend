# REST API standards

The API is the product for the frontend engineer. These rules exist so that a client can
be written against one page of conventions instead of reading every controller.

## Paths

- Base: `/api/v1`. The version is in the path because a client needs to pin it.
- Plural nouns, kebab-case: `/listings`, `/booking-holds`, `/tracking-sessions`.
- No verbs in a path. `POST /bookings`, never `POST /createBooking`.
- Nesting only where the child cannot exist without the parent:
  `/properties/:propertyId/units`. Otherwise filter: `/bookings?unitId=...`.
- A state transition that is not a plain update gets a sub-resource, not a verb:
  `POST /bookings/:id/cancellations`, `POST /listings/:id/submissions`.
- Maximum two levels of nesting. Deeper means the resource model is wrong.

## Methods

| Method   | Use                      | Success        | Idempotent by HTTP |
| -------- | ------------------------ | -------------- | ------------------ |
| `GET`    | Read, never change state | `200`          | Yes                |
| `POST`   | Create, or an action     | `201` or `202` | No, use a key      |
| `PATCH`  | Partial update           | `200`          | No, use a key      |
| `PUT`    | Full replacement, rare   | `200`          | Yes                |
| `DELETE` | Remove or withdraw       | `204`          | Yes                |

`POST` returning `201` includes the created resource and a `Location` header. A `GET`
that changes state is a defect, not a shortcut.

## Status codes

They mean what they mean. Never `200` with `{"success": false}`.

| Code  | When                                                                   |
| ----- | ---------------------------------------------------------------------- |
| `200` | Success with a body                                                    |
| `201` | Created                                                                |
| `202` | Accepted, work continues asynchronously                                |
| `204` | Success, deliberately no body                                          |
| `400` | Malformed request: bad JSON, missing required header                   |
| `401` | Not authenticated, or the token expired                                |
| `403` | Authenticated and refused. Also a disabled feature                     |
| `404` | Does not exist, **or exists and revealing that would leak**            |
| `405` | Method not allowed on an existing path                                 |
| `409` | Conflict with current state: version stale, dates taken, duplicate     |
| `410` | Gone: an expired quote, an expired hold, a terminated tracking session |
| `413` | Body too large                                                         |
| `422` | Well-formed but semantically invalid: validation, policy violation     |
| `423` | Locked: an account locked after repeated failures                      |
| `429` | Rate limited. Always with `Retry-After`                                |
| `500` | Our fault. Never carries detail                                        |
| `503` | A required dependency is down. Readiness fails too                     |

The `403` versus `404` choice is deliberate: when the existence of a resource is itself
information the caller is not entitled to, return `404`.

## The error envelope

One shape for every failure, with no exceptions.

```json
{
  "error": {
    "code": "HOLD_EXPIRED",
    "message": "That hold has expired. Re-quote and try again.",
    "correlationId": "9f0c1f4a-2b7e-4c1d-8a3f-1b2c3d4e5f60",
    "timestamp": "2026-12-02T09:41:00.000Z"
  }
}
```

Optional members, present only when they apply:

| Member              | When                                                                |
| ------------------- | ------------------------------------------------------------------- |
| `details`           | Validation. One entry per field, with `field`, `rule` and `message` |
| `unmetConditions`   | `PUBLISH_GATE_FAILED`. Every unmet condition, not just the first    |
| `retryAfterSeconds` | Rate limiting and in-progress idempotent requests                   |

**Clients switch on `code`, never on `message`.** Codes are part of the contract and
removing one is a breaking change. Messages are reworded freely and will be translated.

## Headers

| Header             | Direction | Meaning                                                    |
| ------------------ | --------- | ---------------------------------------------------------- |
| `X-Correlation-Id` | Both      | Assigned if absent, echoed on every response, in every log |
| `Idempotency-Key`  | Request   | Required on money and inventory mutations                  |
| `If-Match-Version` | Request   | Optimistic concurrency on versioned aggregates             |
| `X-Api-Version`    | Response  | The contract version serving this response                 |
| `Retry-After`      | Response  | Seconds, on `429` and on an in-progress idempotent request |

An inbound correlation id is accepted only if it matches `[A-Za-z0-9_-]{8,128}`. Echoing
arbitrary client input into logs is a log-injection path.

## Idempotency

Every mutation with money or inventory effects requires `Idempotency-Key`.

- The key is scoped to the endpoint and the authenticated caller.
- The same key with the same body returns the stored response, with
  `x-idempotent-replay: true`. The handler does not run again.
- The same key with a **different** body is `409 IDEMPOTENCY_KEY_CONFLICT`. Silently
  accepting it is how one key creates two different bookings.
- While the original is still running, a retry gets `409 IDEMPOTENT_REQUEST_IN_PROGRESS`
  and a `Retry-After`.
- A failed request frees its key, so an honest retry can proceed.
- Keys are remembered for 24 hours.

## Pagination

Cursor-based on every collection. Offset pagination repeats and drops rows when the
underlying set changes between pages, which on a listing search happens constantly.

```
GET /listings?cursor=eyJpZCI6...&limit=20
```

```json
{
  "items": [],
  "pageInfo": { "nextCursor": "eyJpZCI6...", "hasNextPage": true, "limit": 20 }
}
```

- Default 20, maximum 100. A larger value is rejected, not silently clamped.
- The cursor is opaque. Pass back exactly what was returned.
- Ordering is deterministic with a stable tiebreaker, or pagination is unsound.
- No endpoint returns an unbounded collection.

## Filtering and sorting

- Filters are query parameters named for the field: `?intent=short_stay&bedrooms=3`.
- Several values of one filter go comma-separated, `?status=requested,confirmed`, and mean
  any of them. The parameter repeated means the same, and an empty one is no filter.
  Different filters all apply.
- Ranges use explicit suffixes: `?priceMin=...&priceMax=...`, and for dates
  `arrivalFrom` (inclusive) and `arrivalUntil` (exclusive).
- Sorting is one `sort` value naming the order and its direction, from an allowlist:
  `?sort=arrival_asc`, as search's `price_asc`. There is no separate `order` parameter.
  Without `sort` a list keeps its default order and the cursor it always issued.
- A cursor belongs to the sort it was issued under. Under another sort, it is a `422`.
- An unknown parameter or value is a `422`, never silently ignored. A client with a typo
  should find out immediately.
- A filter on a field computed when it is read, such as an offer's `lapsed` or a
  conversation's unread count, applies the same rule in SQL, so a row is never listed
  under a tab its own field contradicts.

## Request and response bodies

- JSON only. `camelCase` members. The database is `snake_case`; the mapping happens in
  the serialiser.
- Dates: instants are RFC 3339 UTC (`2026-12-02T09:41:00.000Z`). Calendar dates are
  `YYYY-MM-DD` and carry no zone, because they genuinely have none.
- Money is always an object: `{ "amountMinor": 45000, "currency": "GHS" }`. Never a bare
  number, never a string, never a float.
- Enums are lower snake_case strings matching the contracts package.
- Absent means absent. Do not send `null` to mean "unchanged" in a `PATCH`.
- Never return an entity. Serialise through an allowlist.

## Authentication

- `Authorization: Bearer <access token>`. Short-lived.
- Refresh tokens are single-use and rotate. Reuse of a consumed refresh token invalidates
  the whole session family and raises a security event.
- Step-up is required before changing a credential or an MFA factor, adding a payout
  beneficiary, approving a disbursement or exporting personal data.
- Authorization is enforced in the use-case against the specific action and resource. A
  route-level role decorator alone is not sufficient and will fail review.
- Every identifier-bearing endpoint has a negative test proving a caller from another
  organization or another partner cannot read or mutate it.

## Documentation

Every endpoint carries `@ApiOperation` with a summary and a description that says
something the signature does not. Every response code that a client can receive is
declared. The OpenAPI document is generated from the implementation, committed, and
checked in CI: a route added without regenerating it fails the build.
