# Architecture decision records

A record exists for a decision that is **expensive to reverse** or whose reasoning will
otherwise be lost and relitigated. A reversible choice does not get one; writing an ADR
for a choice of date library is ceremony.

Each record states the context, the options genuinely considered, the decision, and the
consequences including the bad ones. A record with no downsides listed has not been
thought through.

Records are immutable once accepted. A change supersedes rather than edits, so the
history of what was believed and when stays readable.

| ID                                                          | Decision                                                  | Status   |
| ----------------------------------------------------------- | --------------------------------------------------------- | -------- |
| [0001](ADR-0001-modular-monolith.md)                        | Modular monolith, not microservices                       | Accepted |
| [0002](ADR-0002-booking-consistency.md)                     | Booking consistency enforced by the database              | Accepted |
| [0003](ADR-0003-tracking-privacy.md)                        | Tracking is narrow, consented and self-terminating        | Accepted |
| [0004](ADR-0004-financial-ledger.md)                        | Double-entry ledger as the only financial record          | Accepted |
| [0005](ADR-0005-postgis-optional-geo.md)                    | Canonical numeric coordinates, PostGIS optional           | Accepted |
| [0006](ADR-0006-typescript-and-module-format.md)            | TypeScript 5.9 and CommonJS output                        | Accepted |
| [0007](ADR-0007-test-runner.md)                             | Vitest with SWC as the test runner                        | Accepted |
| [0008](ADR-0008-tenant-scoping-in-the-data-access-layer.md) | Tenant scoping in the data access layer                   | Accepted |
| [0009](ADR-0009-live-tracking-transport.md)                 | Live tracking over server-sent events, woken by Postgres  | Accepted |
| [0010](ADR-0010-free-reservations-and-listing-fees.md)      | Free reservations; revenue from listing fees              | Accepted |
| [0011](ADR-0011-live-chat-transport.md)                     | Live chat over a WebSocket that delivers and never writes | Accepted |

## Writing one

Copy the shape of an existing record. Keep it to a page.

```markdown
# ADR-000N: Short imperative title

- **Status:** Proposed | Accepted | Superseded by ADR-000M
- **Date:** YYYY-MM-DD
- **Requirements:** the SRS IDs this bears on

## Context

What is true that forces a choice. Include the constraint that rules options out.

## Options

What was genuinely considered, and why each was or was not chosen. An option listed
only to be dismissed in one line was not considered.

## Decision

What was chosen, specifically enough to implement.

## Consequences

Good and bad. Name what this makes harder, and what would make it worth revisiting.
```

Decisions still open, with a recommendation on each, live in SRS-PMTP-001 section 30.
