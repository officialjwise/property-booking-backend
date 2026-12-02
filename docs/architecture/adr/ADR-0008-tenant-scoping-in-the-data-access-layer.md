# ADR-0008: Tenant scoping in the data access layer, not row-level security (yet)

- **Status:** Proposed
- **Date:** 2026-12-02
- **Requirements:** ORG-006, INV-E2, NFR-026

## Context

Every organization-owned row (listings, leads, mandates, bookings) belongs to exactly one
organization, and a member of one organization must never read or write another's.
ORG-006 asks for this to be enforced in the data access layer, "so a query cannot
accidentally span tenants". Phase 2 creates the first organization-owned tables; Phase 1
has to decide the mechanism they will use.

The failure this guards against is ordinary: a repository method that forgets its
`organization_id` filter, a `where()` that silently replaces an earlier one, or an
`orWhere()` whose branch escapes the tenant predicate because `AND` binds tighter than
`OR`.

## Options

**Filters written by hand in each repository.** The status quo in most codebases, and the
one that fails exactly as described above. Rejected.

**PostgreSQL row-level security.** A policy on each table compares `organization_id` with
a per-transaction setting, so even a raw query cannot see another tenant's rows. The
strongest guarantee, and the reason it remains on the table. Its costs are real for this
codebase today:

- RLS is bypassed by superusers and by table owners unless forced. Local and CI databases
  connect as the superuser that owns the schema, so tests would prove nothing unless the
  application switched to a separate non-owner role per transaction.
- Every query path needs the setting in force. A path that forgets it sees nothing (good)
  or, with the owner role, everything (bad); which one depends on deployment roles that
  migrations cannot fully control on a managed database.
- Cross-tenant work is legitimate and frequent: public search over published listings,
  moderation, verification, the outbox relay. Each needs a deliberate bypass expressed
  in SQL policies, which turns authorization into a second language in the schema.

**A scoped repository.** Organization-owned tables are reached only through a repository
that takes an `OrganizationScope` derived from the subject and merges it into every
query. The scope is never taken from request input, an empty scope matches nothing, and
cross-tenant reads need an explicit platform-wide scope that only an effective staff role
can obtain.

## Decision

A scoped repository, `TenantScopedRepository`, in the authorization module.

- Reads, counts and updates take an `OrganizationScope` and add `organization_id IN
(scope)` to every branch of the `where`, including each branch of an OR.
- Filtering on the organization column directly is refused. Narrowing goes through
  `scope.narrowTo(id)`, which can only shrink a scope.
- The query builder it returns is pre-filtered and refuses `where()` and `orWhere()`, the
  two calls that can replace or escape the tenant predicate. `andWhere()` with `Brackets`
  expresses everything else.
- An empty scope short-circuits to no rows rather than to no filter.
- A platform-wide scope exists for staff work and is only constructible from a subject
  holding an effective platform role, which itself requires a multi-factor session.

`test/integration/tenant-scoping.spec.ts` proves each rule against a fixture table. Phase 2
repeats the proof against its real tables, as its own prompt requires.

## Consequences

**Good.** The tenant predicate is applied in one place and cannot be dropped by the usual
mistakes. Tests run against the same mechanism as production, whatever role the database
connection has. Cross-tenant access is explicit and greppable.

**Bad.** It is a convention enforced by an API, not by the engine. Raw SQL against an
organization-owned table bypasses it, and only review catches that. A module that
reaches the TypeORM repository for such a table directly also bypasses it.

**Revisit** by adding row-level security underneath, as defence in depth rather than a
replacement, once deployment provides a non-owner application role. The repository and
its tests stay as they are; RLS then catches what review misses.
