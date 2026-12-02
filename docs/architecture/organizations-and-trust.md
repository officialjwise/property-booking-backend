# Organizations and trust

How organizations, memberships, licences, mandates, verification and moderation work, why
they work that way, and which test proves each property. Written for whoever maintains this
code and for the frontend engineer integrating with it.

Modules: `src/modules/organizations`, `src/modules/mandates`, `src/modules/properties`
(identity and ownership only), `src/modules/verification`, `src/modules/moderation`.
Requirements: ORG, TRU, ADM-006 to ADM-011, LEG-002. Invariant: INV-D (D2, D3, D7 here).

## The model

**The organization is the boundary of data access and the employer of agents. The
mandate is the only thing that grants authority over a property.** They are modelled apart
on purpose: an agency that exists, is verified and employs licensed agents still has no
right to market a property until its owner grants a mandate for that property and intent.

- An **organization** has a type (agency, owner, developer, host operator, property
  manager), a market (`countryCode`) and a lifecycle. Only an `active` organization acts
  (ORG-004).
- A **membership** joins a person's single account to an organization in one role:
  administrator, agent, finance or read-only. Removal is a status, never a delete, so what
  the member did stays attributable (ORG-012).
- An **agent profile** carries the licence an agent practises under, as printed on it
  (ORG-013, LEG-002). Its status is derived on every read, never stored.
- An **owner profile** says whether an owner organization is a person or a company.

## Lifecycle

```
draft ──submit──▶ pending_verification ──activate──▶ active ◀──reinstate── suspended
  ▲                       │                            │                       ▲
  └─────return_to_draft───┘                            └────────suspend────────┘
any state but closed ──close──▶ closed
```

Verification drives the first three: submitting an `organization_legal` case moves a draft
to `pending_verification`, its approval activates the organization, its rejection returns it
to draft. Staff drive the rest: support agents and administrators suspend and reinstate,
administrators alone close. Every transition is audited with actor and reason, published as
`organization.status_changed`, and the organization is sent a notice (ORG-019). Activation
is accepted from `draft` too, because outbox events are delivered at least once and only in
order when nothing fails.

Suspension (ORG-005) changes the status and nothing else, which is what preserves
obligations: whatever the organization owes or is owed stays where it is. Its listings
leave public view through the catalogue's own consumer of `organization.status_changed`
(phase 3).

## Tenant scoping (ORG-006, ADR-0008)

Every organization-owned table is reached through a `TenantScopedRepository`, and the
`pmtp/tenant-scoped-access` lint rule makes every other route unreachable in application
code. The rule refuses an organization-owned entity class used as a value anywhere except
`new TenantScopedRepository(Entity)` or a `*_ENTITIES` registry array, a string naming one
of those entities or tables, literal SQL in `.query()` naming one of those tables, and the
query runner by any route. The list of organization-owned entities lives beside the rule in
`eslint-rules/organization-owned-entities.json`, and an integration test fails if a table
with an organization column is missing from it. What the rule cannot see is SQL assembled at
runtime from parts, the residue ADR-0008 accepts until row-level security is decided.

Three additions to the mechanism, within ADR-0008:

- **System scopes.** `OrganizationScope.forSystem(task, ids?)` is how the system reads
  across tenants on nobody's request: resolving a subject's memberships (which must happen
  before any scope exists), reacting to an event, sweeping for expiry. Every task is a named
  member of `SystemTask`, so each cross-tenant read by the system is greppable and adding one
  is a reviewed line. ADR-0008 named the outbox relay as needing such a bypass without
  defining it.
- **Several organization columns.** A mandate belongs both to the owner that granted it and
  the agency that holds it. Such a table names every organization column, and a row is in
  scope when any of them is.
- **Inserts and locks.** `insert` refuses a row for an organization outside the scope;
  `find`, `findOne` and the query builder take row locks.

## Memberships and the last administrator (ORG-009 to ORG-012)

An administrator invites by email address. The invitation is visible at
`GET /me/organization-invitations` to the account verified at that address, and only that
account can accept it; to anyone else it answers `INVITATION_INVALID`, exactly as for an
unknown, lapsed, withdrawn or used one. Invitations lapse after fourteen days. The address
is erased once an invitation is answered. No email is sent yet: delivery arrives with
notifications, and `organization.invitation_created` is published for it.

Memberships are resolved from the database on every request, so a removed member loses
access on their next request. Every change to an organization's members or status takes the
organization row's lock first, and re-reads the actor's memberships under it, so an
administrator removed a moment ago cannot still act as one.

**ORG-011.** An organization that is not closed keeps at least one active administrator.
The use-case counts administrators under the organization's lock and refuses with
`LAST_ADMINISTRATOR`. A deferred constraint trigger,
`organization_memberships_keep_an_administrator`, takes the same lock at commit and refuses
the same change if a use-case is ever bypassed: without the lock, two transactions each
demoting a different administrator would each see the other's still in place.

## Licences (ORG-013, LEG-002, TRU-017)

A licence is required of an agency or property manager in a market that licenses agency
practice. `LICENSED_AGENCY_MARKETS` names those markets with the zone their licence dates
are read in; Ghana licenses agents under the Real Estate Agency Act, 2020 (Act 1047). The
zone is a constant per market rather than a column: this phase stores no time zone for an
organization or a property. A licence lapses at the start of the day after its expiry date
in that zone.

Its status is derived on every read: `not_recorded`, `unverified`, `pending_verification`,
`valid` while an approved verification covers the moment and the licence has not lapsed, and
`expired` otherwise. Changing any licence detail ends the verification of the old details in
the same transaction.

## Notices (ORG-019)

`organization_notices` is what an organization has been told: a suspension, a revoked or
expired mandate, an expired verification, each with its reason. Notices are written by
outbox handlers and are idempotent per source event, so at-least-once delivery never means a
notice twice. `GET /organizations/{id}/notices` lists them, members only.

## Authorization

Policies live in `authorization/domain/policies/organization.policies.ts`; the full matrix of
action against caller is in `organization.policies.spec.ts`. An organization's resources do
not exist to an outsider (`404`); a member without the role is refused openly (`403`);
support agents, verification officers and administrators may read any organization; nothing
here is open to an impersonating support agent. Organization roles reach organization
resources only, never a member's personal account.

## Trade-offs, stated

- **Membership names come from identity.** `AccountDirectory`, a narrow query on identity's
  public surface, gives the verified address (to match an invitation) and display names (for
  the member list), and nothing else.
- **No invitation email.** The invitee must sign in to see it, until notifications exist.
- **A lapsed invitation keeps its address** until it is replaced, withdrawn or accepted; a
  purge for lapsed invitations is not built.
