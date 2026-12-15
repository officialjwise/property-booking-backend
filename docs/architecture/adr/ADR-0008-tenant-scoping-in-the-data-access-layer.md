# ADR-0008: Tenant scoping in the data access layer, not row-level security (yet)

- **Status:** Accepted
- **Date:** 2026-12-02
- **Accepted:** 2026-12-02
- **Revisited:** 2026-12-15, before partners read the data (phase 8 slice 4). Still Accepted;
  see the last section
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

## Why this does not contradict "correctness lives in the database"

`CLAUDE.md` says correctness that matters lives in the database, and INV-A says
explicitly that it is enforced by database constraints and never by application checks.
This decision puts an invariant in the application layer, so the difference has to be
stated rather than assumed, or this ADR becomes precedent for doing the same to any
invariant that is inconvenient to express in SQL.

INV-A is a property of the rows themselves. Two bookings overlapping on one unit is
visible in the table, with no reference to who inserted them, so an exclusion constraint
expresses it exactly and completely. The database needs nothing from the application to
decide it.

INV-E is a property of who is asking. The same row is legitimately readable by its own
organization, by platform staff, by the public search over published listings, and by the
outbox relay, and unreadable by a different organization. The table cannot decide that
alone; it has to be told the subject's scope for the current transaction. Row-level
security is the mechanism for telling it, which is why RLS stays on the table under
Revisit, but the identity still arrives from the application either way. The choice here
is not database versus application, it is which layer of the application carries it.

So the test to apply to a future decision is not "is this an invariant" but "can the
database decide it from the rows alone". Where it can, it must, and no ADR should argue
otherwise.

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
organization-owned table bypasses it, and so does a module that reaches the TypeORM
repository for such a table directly.

Leaving that to review is not acceptable, because `CLAUDE.md` states that code review is
not evidence. So the bypass is closed mechanically, on the same terms as the module
boundaries: an ESLint rule makes the TypeORM repository and the query runner
unreachable for organization-owned entities outside `TenantScopedRepository`, with no
exceptions, and the list of those entities lives next to the rule. **This rule is part of
Phase 2's definition of done**, because Phase 2 creates the first organization-owned
tables and the rule has nothing to constrain until then. Until it exists, this decision
is enforced by convention alone, which is weaker than this ADR claims.

Raw SQL against those tables remains outside what a lint rule can see. That residue is
the honest cost of this decision, and it is what the Revisit below removes.

**Revisit before Phase 8.** Phase 8 is where partner distribution makes INV-E evidence
due, and where a cross-tenant read stops being a bug and becomes a breach. By then,
decide on row-level security underneath this, as defence in depth and not a replacement,
which needs deployment to provide a non-owner application role so that tests exercise
the same path as production. The repository and its tests stay as they are; RLS then
catches both the raw SQL the lint rule cannot see and anything the rule is later made to
permit.

## Revisited, 2026-12-15: before partners read the data (phase 8 slice 4)

The status is unchanged: Accepted. This section records the revisit the Consequences
above asked for before Phase 8, made before the first outside party reads anything.

**The question.** Now that a partner, an outside party, reads the catalogue, is row-level
security the right call: either under the scoped repository, as defence in depth, or for
the partner's reads alone?

**What changed.** A cross-tenant read by a partner is a breach, not a bug, and the
consequence of a forgotten filter is now a disclosure to a third party. That raises the
value of a guard the engine enforces.

**What did not change, and why it decides the answer.**

- **Partner scope is not organization scope.** A partner reads the published listings
  of every organization whose plan grants feed access. A policy keyed on
  `organization_id` has nothing to compare for it. Expressing a partner's scope in a
  policy would mean writing the publish gate in SQL policies: authority, verification,
  moderation, the listing fee, the entitlement. That is the "second language in the
  schema" this record rejected, now for the most complex rule in the system.
- **The leak INV-E1 guards against is a field, not a row.** Row-level security does not
  decide which columns a reader sees. Column privileges do, but only per database role,
  not per partner.
- **The costs above still stand for the member paths.** CI and local databases connect
  as the owning superuser, so a policy would prove nothing in a test unless every
  transaction switched to a non-owner role. Deployment has not provided one, and the
  migrations cannot create one on a managed database without a privilege it may not
  grant.

**Decision.**

1. **Organization-keyed row-level security stays deferred**, for the reasons above,
   which this revisit did not change.
2. **Partner reads are isolated structurally, not by policy.**
   - A partner request reads only its own rows of `partner_feed_changes`. The partner's
     id comes from its authenticated credential, never from the request.
   - Every item is built from the public view of a listing, the same answer the public
     listing page gives. That view is gate-checked and cut to the listing's address
     policy at the moment of the read, then built through a closed allowlist of fields
     (`PARTNER_FEED_FIELDS`). No entity is ever serialised, and no object is spread.
   - A partner key is refused everywhere but the partner surface, by a global guard.
   - INV-E1 is proven by adding columns to the catalogue's tables and fields to the
     public view, and showing that neither reaches a partner payload.
3. **A database role for partner reads is the defence in depth still owed.** It would
   hold column grants on a feed table and a policy on the partner's id. It needs
   deployment to provide a non-owner application role and the privilege to create one.
   It is owed before the first production partner is given a credential, and is
   recorded as such in the phase 8 evidence.
4. **Production refuses the partner feed at boot until `[GATE-PARTNER]` closes**, as
   `docs/requirements/srs-reference.md` maps the gate to `FEATURE_PARTNER_FEED`. So no
   outside party reads production data before a human lifts that refusal. Whoever lifts
   it has this owed item in front of them.

**What would change this answer.** Any of these would make row-level security due:

- a partner path that writes;
- a partner path that reads a table other than the feed's;
- deployment providing a non-owner role, which makes the test path the production path.
