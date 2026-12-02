# Phase 2: Organizations, mandates and verification

> Paste into Claude Code at the repository root. Phase 1 must be complete and its
> authorization tests green.

## Context

Phase 1 established who someone is. This phase establishes what they are entitled to act
on, which is a different question and the one that keeps a property from being marketed
by someone with no right to market it.

The central distinction: **the organization is the boundary of data access and the holder
of licences. The mandate is the only thing that grants authority over a specific
property.** Conflating them is how an agency ends up listing a property it does not
represent, so they are modelled apart deliberately.

## Requirements to satisfy

**ORG-001 to ORG-028** and **TRU-001 to TRU-033** in full.

| Area                     | IDs                |
| ------------------------ | ------------------ |
| Organizations            | ORG-001 to ORG-008 |
| Memberships, staff roles | ORG-009 to ORG-015 |
| Mandates                 | ORG-016 to ORG-023 |
| Commercial terms         | ORG-024 to ORG-028 |
| Verification cases       | TRU-001 to TRU-008 |
| Evidence handling        | TRU-009 to TRU-016 |
| Licensing checks         | TRU-017 to TRU-021 |
| Trust signals            | TRU-022 to TRU-025 |
| Moderation               | TRU-026 to TRU-033 |

Also **ADM-006 to ADM-011** (queues, claim semantics) and **LEG-002** (licence fields).

## Build

### 1. Organizations (`src/modules/organizations`)

`Organization`, `OrganizationMembership`, `AgentProfile`, `OwnerProfile`, `Branch`.

- Lifecycle: `draft`, `pending_verification`, `active`, `suspended`, `closed`. Only
  `active` publishes listings or receives payouts (ORG-004).
- **Suspension preserves obligations.** Listings leave public search; existing confirmed
  bookings and payment obligations stay intact and visible to both parties (ORG-005).
- Every record created by a member carries the organization id, and **every
  organization-scoped query filters by it in the data access layer**, not in a controller
  (ORG-006).
- The last administrator cannot be removed or demoted (ORG-011).
- Removing a membership ends access immediately, flags that member's open leads for
  reassignment, and leaves the historical record of their actions intact (ORG-012).
- `AgentProfile` carries licence identifier, status, class, issuing authority and expiry
  where the market licenses agency practice (ORG-013, LEG-002).

### 2. Mandates

The authority model. Read ORG-016 to ORG-023 carefully before writing any of it.

- A mandate records the granting owner, receiving organization, property or properties,
  permitted intents, exclusivity, commission basis, start, end and status.
- **Immutable version set.** Changing terms creates a new version, so what was in force
  on any past date is reconstructible (ORG-021).
- Revocable by the owner at any time, taking effect immediately on publishing and viewing
  capability (ORG-017).
- Expiry or revocation withdraws every dependent listing within a bounded period, with
  the reason recorded and the organization notified (ORG-019). Implement this as an
  outbox-driven reaction, not a synchronous cascade in the revoke request.
- A second active exclusive mandate for the same property and intent is prevented, and
  the conflict is surfaced to the owner (ORG-020).
- **Revoking a mandate does not cancel confirmed bookings or in-flight payments.**
  Settlement follows the commission terms in force when the transaction occurred
  (ORG-023). This is the subtle one.

### 3. Verification (`src/modules/verification`)

- `VerificationCase`, `VerificationEvidence`, `VerificationDecision`.
- Subject types: individual identity, organization legal existence, agency licence,
  property authority, payout beneficiary (TRU-002).
- States and transitions per TRU-003, every transition audited with actor and reason.
- An approval carries a validity period and **expires automatically**, triggering
  re-verification rather than silently continuing (TRU-004).
- Two cases of the same type cannot be open for one subject (TRU-006).
- Licence and ownership decisions are made by a person holding the verification officer
  role, never automatically (TRU-007). Automated pre-checks may score and flag, recorded
  as advisory (TRU-008).
- **A check that cannot be completed leaves the subject unverified.** Never default to
  verified on failure or timeout (TRU-020).

### 4. Evidence handling

The most sensitive data in this phase.

- Private object storage only. Never a public bucket, never a public URL (TRU-009).
- Reachable only through a short-lived signed URL issued to an authenticated verification
  officer, **and every issuance is logged** with officer, case, file and timestamp
  (TRU-010).
- Validated by actual content type rather than extension, size-limited, virus scanned,
  quarantined until the scan passes (TRU-011).
- Location and device metadata stripped from images before storage (TRU-012).
- Retained only for the required period, deleted on schedule by a job whose runs are
  recorded (TRU-013).
- **Never exposed to any public endpoint, partner feed, search index, analytics event or
  moderator role** (TRU-014). The decision summary that other modules consume carries
  level, status, validity dates and a reference, and nothing else (TRU-015).

### 5. Moderation

- `FlaggedContent`, a moderation queue with severity, and the actions in TRU-028.
- Content taken down becomes immediately unavailable to public search, partner feeds and
  direct links, with the reason shown to its owner (TRU-029).
- One appeal, decided by a different person than the original decision (TRU-030).
- Moderators can act on listings, media, reviews and profiles, and **cannot read identity
  evidence, payment details or location** (section 3.1 of the SRS).

## Contracts to export

`OrganizationType`, `OrganizationStatus`, `MandateStatus`, `VerificationSubjectType`,
`VerificationStatus` (already present), plus request and response types for every
endpoint.

## Tests

**Unit**

- Mandate validity as a pure function of dates, status and intent.
- Exclusivity conflict detection.
- Verification state machine, including every illegal transition being refused.

**Integration**

- The last administrator cannot be removed, under concurrency.
- Mandate revocation emits the event that withdraws dependent listings.
- Verification expiry propagates to publishing eligibility.
- Evidence access writes an access log row every time.
- Organization scoping holds at the data access layer: a query built without an explicit
  organization filter still cannot return another tenant's rows.

**End-to-end**

- Create organization, invite a member, accept, assign a role, remove the member.
- Grant a mandate, publish under it, revoke it, confirm withdrawal.
- Submit a verification case with evidence, review it, approve it, let it expire.
- **Cross-organization denial on every identifier-bearing route added in this phase.**
- A moderator attempting to read verification evidence is refused.

## Evidence to record

**INV-D2** mandate revocation withdraws dependent listings within the stated period.
**INV-D3** licence expiry blocks publication and viewing assignment.
**INV-D7** identity evidence and title documents never reach a public, partner, index or
moderator surface.

INV-D1, D4, D5 and D6 close in Phase 3, when the publish gate itself exists.

## Do not

- Do not let a mandate be edited in place. Version it.
- Do not cascade a revocation synchronously inside the revoke request. Emit an event.
- Do not store extracted document fields alongside the decision. The decision is the
  product; the evidence is not.
- Do not build an automated licence approval. TRU-007 requires a person.

## Done when

`pnpm verify` passes, the ORG and TRU rows read `verified`, the three INV-D evidence
items above are green, OpenAPI and Postman are regenerated and committed.

Additionally, because this phase creates the first organization-owned tables:

- An **ESLint rule makes the bypass unreachable**, not merely discouraged. The TypeORM
  repository and the query runner must be unavailable for organization-owned entities
  outside `TenantScopedRepository`, with no exceptions, and the list of those entities
  lives beside the rule so adding a table without adding it to the list is visible in
  review. ADR-0008 commits to this rule as part of this phase: that ADR chose an
  application-layer mechanism for INV-E over row-level security, and accepted the
  resulting bypass only on the condition that lint closes it, since `CLAUDE.md` holds
  that code review is not evidence. Until the rule exists, ORG-006 is enforced by
  convention and should not read `verified`.
- `ORG-011` throws `LAST_ADMINISTRATOR`. The code is already published in the contracts
  package and is currently returned by nothing.
- The tenant-scoping proof is repeated against the real organization-owned tables, not
  only the fixture table ADR-0008 cites.
