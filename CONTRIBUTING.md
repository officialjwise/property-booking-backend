# Contributing

## Before your first change

```bash
pnpm bootstrap
pnpm db:up
pnpm db:migrate && pnpm db:seed
pnpm verify      # confirm a clean baseline before you change anything
```

Read [`CLAUDE.md`](CLAUDE.md). It is written for Claude Code but it is the shortest
accurate statement of how this codebase works, and it applies to people too.

## The loop

1. Branch from `main`: `feat/<area>-<short>`.
2. Build a **vertical slice**: migration, contracts, domain, use-case, endpoint,
   authorization, tests. Not a layer at a time.
3. `pnpm verify` before every commit.
4. `pnpm docs:api` if you touched a route, a DTO or a response.
5. Update `docs/requirements/traceability-matrix.md` in the same commit.
6. Open a pull request and fill in the template honestly.

## The standards

| Topic                              | Document                                                                 |
| ---------------------------------- | ------------------------------------------------------------------------ |
| Module layout, money, time, errors | [coding-standards](docs/engineering/coding-standards.md)                 |
| Paths, status codes, pagination    | [rest-api-standards](docs/engineering/rest-api-standards.md)             |
| Migrations, constraints, indexes   | [database-standards](docs/engineering/database-standards.md)             |
| What belongs in which suite        | [testing-strategy](docs/engineering/testing-strategy.md)                 |
| Branches, commits, releases        | [git-and-release-workflow](docs/engineering/git-and-release-workflow.md) |
| Requirement IDs and gates          | [srs-reference](docs/requirements/srs-reference.md)                      |

## Five things that will fail review

1. **Authorization only in a guard.** It belongs in the use-case, against the action and
   the specific resource, with a negative test on every identifier route.
2. **An entity returned from a controller.** Serialise through an allowlist. The day
   someone adds a column is the day it leaks.
3. **A generated migration nobody read.** Hand-written SQL, reviewed line by line, run on
   a fresh database and a populated one.
4. **An invariant touched with no evidence.** `INV-A` through `INV-E` need a passing test
   whose output is recorded. A review is not evidence.
5. **Money as a number, or a stay date as an instant.** Both are in the contracts
   package for a reason.

## Decisions

A choice that is expensive to reverse gets an [ADR](docs/architecture/adr/). A reversible
one does not; writing a record for a choice of date library is ceremony.

If implementation shows a requirement is wrong, say so in the pull request naming the ID,
recommend an alternative, and update the specification and the matrix once settled. Do
not quietly build something different: the traceability matrix becomes fiction and nobody
finds out until an audit.

## Reporting a problem

Quote the `X-Correlation-Id` from the response. Every log line, audit event and error
body for that request carries it, which turns a vague report into a one-query
investigation.
