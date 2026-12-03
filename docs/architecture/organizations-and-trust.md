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
expired mandate, an expired verification, a take-down of its content and the outcome of its
appeal, each with its reason. Notices are written by outbox handlers and are idempotent per
source event, so at-least-once delivery never means a notice twice.
`GET /organizations/{id}/notices` lists them, members only.

## Authorization

Policies live in `authorization/domain/policies/organization.policies.ts`; the full matrix of
action against caller is in `organization.policies.spec.ts`. An organization's resources do
not exist to an outsider (`404`); a member without the role is refused openly (`403`);
support agents, verification officers and administrators may read any organization; nothing
here is open to an impersonating support agent. Organization roles reach organization
resources only, never a member's personal account.

## Mandates and authority (ORG-016 to ORG-028, INV-D2, INV-D3)

**Authority over a property is ownership or a mandate, and nothing else.** Ownership is the
property's owning organization, proven by an in-date `property_authority` verification. A
mandate is granted by that owner to another organization, for named properties and intents,
for a period (instants: no time zone is assumed), on commission terms in basis points or
integer minor units with a currency. It confers authority only once accepted, only for its
intents, only inside its period, and only while the owner's ownership is itself verified.

```
offered (draft) ──accept──▶ active ──revoke──▶ revoked
      └──────────revoke────────┘  └──period ends──▶ expired
```

- **Versions (ORG-021).** Changing the terms or the end date makes a new version, effective
  now; no version is edited (`mandate_versions` is append-only), so the terms in force on any
  past date are read back with `inForceAt`, after revocation included (ORG-023).
- **Exclusivity (ORG-020).** An exclusion constraint on `mandate_coverages` refuses any live
  mandate overlapping an exclusive one for the same property and intent: an exclusive mandate
  occupies the whole lane, `int8range(NULL, NULL)`, a non-exclusive one a lane of its own. The
  use-case checks first and names every conflict; the constraint holds when two offers race.
- **Revocation and expiry take effect at once (ORG-017).** The authority query reads the
  mandate's status and period when asked, so a revoked mandate, or one past its end, gives no
  authority from that instant, before anything has reacted.

### The boundary phase 2 owns, and where the rest closes

Phase 2 builds no listing and no publication state: the phase 3 prompt reserves them, and
this phase's own "publish under it, confirm withdrawal" test cannot be built without them.
So INV-D2 and INV-D3 are proven up to the boundary, and the rest is phase 3's.

| Step                                        | Where                                                                                                                                                                                                                                    | Proven by                                                                                                                                                                              |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authority and eligibility flip at once      | `EligibilityQueries.forPublishing` and `forViewingAssignment`, exported for phases 3 and 5: organization active, its legal verification in date, the agent's licence valid where the market requires it, ownership or a mandate in force | `mandates.spec.ts` (INV-D2, INV-D3), `mandates.e2e-spec.ts`                                                                                                                            |
| The event, in the same transaction          | `mandate.revoked` and `mandate.expired`, naming every property and intent, both organizations and the reason; `verification.approval_ended`; `organization.status_changed`                                                               | `mandates.spec.ts` (written with the revocation, and not when it fails)                                                                                                                |
| Expiry detected by a recorded sweep         | `MandateExpiryJob` and `ApprovalExpiryJob` every 60 seconds in the worker role, each run in `job_runs`                                                                                                                                   | `mandates.spec.ts`, `verification.spec.ts`                                                                                                                                             |
| Delivered within a bounded period, and told | The relay polls every two seconds; a failed delivery retries with backoff and dead-letters after eight attempts, counted by `backlog()`; the organization gets a notice with the reason                                                  | `mandates.spec.ts`, `mandates.e2e-spec.ts`                                                                                                                                             |
| **Listings withdrawn**                      | **Phase 3**: a handler for the same events withdraws every listing resting on the authority lost, reason recorded (PROP-022)                                                                                                             | **Phase 3**: the integration test "loss of each condition after publication withdraws the listing" must cover revocation and expiry of a mandate and the end of a licence verification |

The stated period: an expiry is detected within one sweep interval (60 seconds) of the
instant it happens; a revocation's event is committed with it; either is delivered on the
relay's next poll (2 seconds) when the relay is healthy, and the eligibility queries never
wait for either.

## Verification (TRU-001 to TRU-008, TRU-017 to TRU-021)

An organization's administrators open a case for something the organization answers for:
itself (`organization_legal`, `payout_beneficiary`), an agent's licence (`agency_licence`,
subject: the agent profile), a member's identity (`individual_identity`, subject: the
member's user id), or a property it owns (`property_authority`). Verification never imports
the modules whose subjects it verifies: they register a resolver per subject type in
`VerificationSubjectRegistry`, and react to its events.

```
draft ──submit──▶ submitted ──claim──▶ in_review ──approve──▶ approved ──expire──▶ expired
  ▲                                       │  ├──reject──▶ rejected
  └──submit── more_information_requested ◀┘──request_information
```

Every transition is recorded in `verification_case_transitions` with actor and reason.
One case of a type may be open per subject (`verification_cases_one_open_uniq`).

**Only a person decides (TRU-007).** There is no automated decision path, and the database
makes one impossible rather than merely absent: a decision row is refused unless its
decider holds the verification officer role at that moment, and a case cannot become
`approved` without such a decision. Automated pre-checks (the licence register lookup) are
recorded beside the case as advice (TRU-008); one that cannot complete says `unavailable`
and proves nothing (TRU-020).

**Approvals lapse on their own (TRU-004).** An approval carries its validity, and for a
licence it can never run past the licence itself. Whether a subject is verified is computed
from the validity at the instant asked, so a lapsed approval stops counting at once, before
any job runs. The expiry sweep then expires it, records the run, opens the re-verification
and publishes `verification.approval_ended`, on which the organization is told and, from
phase 3, the catalogue withdraws what depended on it. Changing a licence's details ends its
approval early, in the same transaction.

## Evidence (TRU-009 to TRU-016, INV-D7)

The most sensitive data the platform holds before payments exist.

- **Accepted by content.** A file is a PDF, JPEG or PNG by its first bytes, or it is refused
  (`EVIDENCE_REJECTED`); at most 10 MiB; at most twenty per case.
- **Stripped before storage.** JPEG application segments and comments, and every PNG
  ancillary chunk that does not change how pixels render, are removed before anything is
  stored. A file that does not parse as what its bytes claim is refused, not passed through.
- **Quarantined until scanned.** The scan runs after the upload commits. Clean releases it;
  infected destroys the content and records why; a scan that cannot complete leaves it
  quarantined, retries, and dead-letters, and is never read as clean.
- **Opened only by a logged link.** The officer holding the case asks for a link; the
  issuance is logged in `evidence_access_grants` with officer, case, file and time, and the
  link works for two minutes. The link's signature is its credential, as with an object
  store's signed URL; an altered, expired or never-issued link answers 404.
- **Deleted on schedule.** Kept for `EVIDENCE_RETENTION_DAYS` from the decision, then
  deleted by a job whose runs are recorded with counts; the row stays, content-free, and
  names the run that deleted it.
- **Never reachable from elsewhere.** The verification module's `public.ts` exports no
  evidence type, store or link: what other modules see is the summary of TRU-015, level,
  status, validity and a reference. The event bus never carries an evidence identifier:
  `verification.evidence_received` names the case, and the scan handler scans whatever the
  case holds in quarantine. Audit metadata carries identifiers only.

INV-D7 is proven by sweeping, not by listing: `evidence-exposure.e2e-spec.ts` builds a world
holding a registration certificate, an identity document carrying location (opened by an
officer) and a title deed, plus a moderation history, then makes every read in the OpenAPI
document as an anonymous caller and as a moderator with every identifier filled in, and
holds every answer, and every outbox payload, to containing nothing that would show evidence
had leaked: the files' content, ids, storage keys, digests, grant ids, link signatures, or the
field names and kinds only evidence carries. It also proves no operation except the
applicant's and officer's own describes evidence in its schema, and pins the verification
module's public surface. The sweep found one leak while being written: the scan event carried
the evidence id. It now names the case.

Partner feeds, the search index and analytics do not exist yet. Each can only be fed from the
outbox and from other modules' public surfaces, both held by the sweep; each must repeat the
sweep against its own surface when it is built.

## Providers: which adapters are real

| Port                    | Adapter in production                                                | Deterministic stand-in (tests, local) |
| ----------------------- | -------------------------------------------------------------------- | ------------------------------------- |
| `EvidenceStore`         | `LocalEvidenceStore`, real, single node. S3 is refused at boot       | `MemoryEvidenceStore`                 |
| `MalwareScanner`        | `FailClosedMalwareScanner`: no scanner is contracted, nothing passes | `SignatureMalwareScanner` (EICAR)     |
| `ImageMetadataStripper` | `InProcessImageMetadataStripper`, real, deterministic, also tested   | none needed: the real one             |
| `LicenceRegistry`       | `UnavailableLicenceRegistry`: no register is integrated              | `DeterministicLicenceRegistry`        |

No virus scanning service, licensing register or object store is integrated, and nothing
claims one is (INV-E). Production refuses the stand-ins at boot. With the launch adapters,
evidence uploads stay quarantined until a scanner is contracted: verification fails closed.

## Queues and claims (ADM-006 to ADM-011)

Verification cases and moderation flags wait in staff queues, without what another member of
staff holds: verification oldest first, moderation most severe first and oldest first within
a severity. A claim is one conditional update, so of two staff claiming at once exactly one
succeeds; it lasts thirty minutes, ends on release or decision, and only its holder decides.
Claims, releases and decisions are audited. The semantics live once, in
`src/common/queues/work-claims.ts`, and both queues use them.

Moderation appeals are a second look rather than a work queue: they are not claimed. Each is
decided by one conditional update, so of two moderators deciding at once one does and the
other is told it has been decided (`APPEAL_NOT_PERMITTED`).

## Trust signals and the public profile (TRU-022 to TRU-025)

`GET /organizations/{id}/public-profile` is public. Only an active organization has one, and
not while it is taken down: anything else is `404`, the same answer as for an id that does not
exist. It carries the display name, type, country and trust signals, never the legal name,
members or status history.

A trust signal is a verification in force when asked: its kind, level and end of validity,
taken from the summary of TRU-015 and nothing else. It is computed at the instant of the
request from the approval's validity, so a lapsed or ended approval is gone from the profile
at once, before any sweep. Only the organization's legal verification shows publicly: who
its people are and how it is paid are not the public's.

## Moderation (TRU-026 to TRU-033)

`src/modules/moderation`. It imports none of the modules whose content it moderates: each
registers a resolver in `ModeratedContentRegistry` saying whether an item is published and
whose it is, reads `ModerationQueries` before it serves, and reacts to its events. In phase 2
only profiles exist, registered by `organizations`; listings and media arrive in phase 3,
reviews later, and until a kind is registered it cannot be reported.

- **Reports.** Anyone signed in reports what is published (`POST /content-reports`); anything
  else, including what is already taken down, is `404`. Reports of one item collect on its
  one open flag, one per person, so nobody raises a flag's count or severity by repeating
  themselves. Two first reports at once make one flag: everything that changes whether one
  item is up takes a transaction-scoped advisory lock on that item first. The reporter learns
  only that the report was received; the organization never learns who reported it.
- **Severity.** Each reason carries a severity, and a flag is as severe as its worst report.
  The queue orders by `queue_key`, the first report's time pushed back a century per step of
  severity, so one indexed column gives most severe first, then oldest.
- **Decisions.** The moderator holding a flag dismisses it or takes the content down, always
  with a reason. A take-down is a row in `content_takedowns`, written in the deciding
  transaction with its `moderation.content_taken_down` event; every public surface reads that
  table as it serves, so the content is unavailable from the moment of commit, with nothing
  to expire or invalidate. The organization is told why, and sees its take-downs and
  restorations with their reasons in `GET /organizations/{id}/moderation-decisions`. A
  dismissal changed nothing of theirs and is not shown to them.
- **Appeals.** The organization's administrators appeal a take-down once
  (`moderation_appeals_one_per_decision`). A moderator other than the one who decided
  decides it: the policy refuses the original moderator, their appeal queue omits it, and the
  database refuses it too (`moderation_appeals_another_decides`). Overturning records a
  `restore` decision and ends the take-down in the same transaction; upholding leaves it down.
  The organization is told either way, with the reason.
- **The record.** Reports and decisions are append-only; flags, take-downs and appeals are
  never deleted. Claims, releases, decisions, appeals and their outcomes are audited.
- **What moderators cannot reach.** Moderators act on published content only. Nothing in the
  moderation policies grants them anything on verification, evidence, payments or location,
  and the verification policies refuse them every action (SRS 3.1, INV-D7).

Where TRU-029 is not yet closed: public search and partner feeds do not exist. They must
filter by `ModerationQueries.takenDownAmong` as they serve and react to
`moderation.content_taken_down` and `moderation.appeal_decided`; the direct link, the one
public surface phase 2 has, is proven.

## Trade-offs, stated

- **Membership names come from identity.** `AccountDirectory`, a narrow query on identity's
  public surface, gives the verified address (to match an invitation) and display names (for
  the member list), and nothing else.
- **No invitation email.** The invitee must sign in to see it, until notifications exist.
- **A lapsed invitation keeps its address** until it is replaced, withdrawn or accepted; a
  purge for lapsed invitations is not built.
