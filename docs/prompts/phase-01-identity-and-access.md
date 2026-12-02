# Phase 1: Identity, sessions and access control

> Paste this into Claude Code at the repository root. `CLAUDE.md` carries the standards;
> this prompt carries the scope.

## Context

Phase 0 is complete: the workspace, configuration, logging, error envelope, correlation,
health endpoints, database layer, audit trail, transactional outbox, idempotency facility
and the four test suites all exist and pass.

This phase builds the thing every later phase depends on. Every authorization decision in
the catalogue, the booking path, the tracking sessions and the partner feed rests on what
is built here, so it is worth getting exactly right rather than quickly.

## Requirements to satisfy

**ACC-001 to ACC-038** in full. In particular:

| Area                       | IDs                |
| -------------------------- | ------------------ |
| Registration               | ACC-001 to ACC-010 |
| Credentials                | ACC-011 to ACC-017 |
| Sessions, tokens           | ACC-018 to ACC-024 |
| MFA                        | ACC-025 to ACC-030 |
| Recovery, consent, closure | ACC-031 to ACC-038 |

Also: **ADM-001 to ADM-005** (staff roles, mandatory MFA, use-case authorization, audit),
**PLT-002** (audit coverage of authentication events), **NFR-026** (negative
authorization tests).

## Build

### 1. Identity module (`src/modules/identity`)

Entities: `User`, `UserCredential`, `Session`, `MfaFactor`, `ConsentRecord`,
`VerificationToken`, `LoginAttempt`.

- `User` carries status (`pending_verification`, `active`, `suspended`, `closed`), email,
  phone, display name, locale, time zone, and the accepted terms and privacy versions.
- One account is one person. Roles and organization memberships hang off it rather than
  creating separate account types, because a person is frequently a guest, an owner and
  an agency employee at the same time.
- Credentials are Argon2id with the algorithm and parameters encoded in the stored hash,
  so parameters can change later without a forced reset. Rehash on login when the stored
  parameters are outdated (ACC-012).
- Implement a `PasswordHasher` port. The Argon2id adapter is the default; a fallback
  using `node:crypto` `scrypt` keeps the suite runnable where the native binding will not
  build. The stored hash's prefix says which produced it.

### 2. Authentication

- `POST /auth/register`, `POST /auth/verify-email`, `POST /auth/login`,
  `POST /auth/refresh`, `POST /auth/logout`, `POST /auth/password-reset/request`,
  `POST /auth/password-reset/confirm`, `GET /me`, `GET /me/sessions`,
  `DELETE /me/sessions/:id`. _Built on resource paths; see Amendments below._
- **Uniform failures.** Unknown identifier, wrong credential and unverified account are
  indistinguishable in content _and in timing_. Compare against a dummy hash when the
  user does not exist, so the response time does not reveal existence (ACC-014).
- **Refresh rotation.** Single use. Reuse of a consumed refresh token invalidates the
  entire session family and raises a security audit event (ACC-019, ACC-020).
- Verification tokens and one-time codes are stored only as hashes, expire within 15
  minutes and are invalidated on first use (ACC-006).
- Rate limit per identifier _and_ per source address, with progressive delay and a
  temporary lock. A password reset does not lift the lock (ACC-015, ACC-016).

### 3. Multi-factor

- TOTP to RFC 6238. **Implement it directly against the RFC test vectors rather than
  adding a library**: it is a small, well-specified algorithm and this removes a
  dependency from the authentication path. Unit test against the published vectors.
- Drift window of at most one step either side, and a used code cannot be reused within
  its window (ACC-027).
- Recovery codes shown once, stored only as hashes (ACC-028).
- **Mandatory and non-removable for every platform staff role** (ACC-025, ADM-002).
- Step-up before changing a credential, changing MFA, adding a payout beneficiary,
  approving a disbursement or exporting personal data (ACC-029).

### 4. Authorization (`src/modules/authorization`)

This is the part to get right.

- A `Policy` abstraction evaluated **in the use-case against the action and the specific
  resource**, not a route decorator. A route guard may reject early, but it is never the
  only check.
- Subject context: user, platform roles, organization memberships with roles, partner
  identity, impersonation.
- `AuthorizationService.ensure(subject, action, resource)` throws `AppError` with
  `FORBIDDEN` or, where existence itself is privileged, `NOT_FOUND`.
- Organization scoping is applied in the **data access layer**, so a query cannot
  accidentally span tenants (ORG-006).
- A `@RequireStepUp()` decorator and a `@Roles()` guard exist for early rejection, with
  the real check still in the use-case.

### 5. Consent and closure

- A consent record per purpose with the lawful basis, notice version, timestamp and
  capture mechanism (ACC-032).
- Marketing consent separate from service consent; withdrawing the former does not impair
  the latter (ACC-033). Withdrawal is a new event, never an amendment (ACC-034).
- Account closure anonymises personal data while preserving financial, booking and audit
  records, and the retained set is documented (ACC-036). Closure is refused while an
  active booking, open payment or open dispute exists, and says why (ACC-037).

## Contracts to export

Add to `packages/contracts`: `UserStatus`, `PlatformRole`, `OrganizationRole`,
`ConsentPurpose` (already present), plus request and response types for every endpoint
above, and the new error codes if any are needed beyond those already defined.

## Tests

**Unit**

- TOTP against the RFC 6238 published test vectors, including drift and reuse.
- Password policy, including the breached-credential check.
- Token claim construction, expiry arithmetic with `FixedClock`.
- Policy evaluation as a pure function, across the full role and resource matrix.

**Integration**

- Refresh rotation: a consumed token is rejected and kills the family.
- Lock behaviour after repeated failures, and that a reset does not lift it.
- Session revocation takes effect within the access token lifetime.
- Consent withdrawal writes a new record and leaves the original.
- Concurrent logins do not corrupt the session family.

**End-to-end**

- Register, verify, login, refresh, access a protected route, logout.
- Uniform failure for unknown identifier, wrong password and unverified account. Assert
  the response body is **identical** in all three.
- MFA enrolment and challenge, including recovery code use.
- Step-up required on each operation that needs it.
- **A negative authorization test on every identifier-bearing route**: another user,
  another organization, no session. This is NFR-026 and it is not optional.

## Evidence to record

No `INV-*` evidence closes in this phase, but the following must be green before Phase 2
starts, because Phase 2's authority model is built on them:

- Uniform authentication failure, asserted on body and on timing.
- Refresh reuse detection.
- A negative authorization test on every route added in this phase.
- Audit events written for login success, login failure, token reuse, MFA change and
  consent grant and withdrawal.

## Do not

- Do not add a social or federated login provider. ACC-010 is P2 and it widens the
  attack surface before the basics are proven.
- Do not put authorization only in a guard.
- Do not log a credential, a token, a one-time code or a recovery code. The redaction
  layer is a safety net, not permission.
- Do not return a user entity from a controller.
- Do not introduce a permissions library. The model is small and explicit is better.

## Done when

`pnpm verify` passes, the traceability matrix rows for ACC and the named ADM and PLT rows
read `verified`, OpenAPI and Postman are regenerated and committed, and the evidence
above is green.

## Amendments made during the build

The prompt was written before the code. Where the build differs, the difference and its
reason are recorded here, as `docs/prompts/README.md` asks.

### Endpoints are resource paths

`CLAUDE.md` and the REST standard forbid verbs in paths, and this prompt says
`CLAUDE.md` carries the standards. Every capability above exists, on these paths:

| Prompt                                                   | Built                                      | Notes                              |
| -------------------------------------------------------- | ------------------------------------------ | ---------------------------------- |
| `POST /auth/register`                                    | `POST /auth/registrations`                 | `202`, identical for every address |
| `POST /auth/verify-email`                                | `POST /auth/email-verifications`           | completes registration             |
| `POST /auth/login`                                       | `POST /auth/sessions`                      | creates a session                  |
| `POST /auth/refresh`                                     | `POST /auth/tokens`                        | rotates the refresh token          |
| `POST /auth/logout`                                      | `DELETE /me/sessions/current`              | ends this session                  |
| `POST /auth/password-reset/request`                      | `POST /auth/password-resets`               |                                    |
| `POST /auth/password-reset/confirm`                      | `POST /auth/password-resets/confirmations` |                                    |
| `GET /me`, `GET /me/sessions`, `DELETE /me/sessions/:id` | unchanged                                  |                                    |

Added because the flows need them: `PATCH /me` (profile), and `GET /legal-notices`, which
tells a client which notice versions an acceptance must name.

### Registration takes no password

`POST /auth/registrations` reserves the address; `POST /auth/email-verifications` sets the
password, profile and consents. Taking the password at registration allows account
pre-hijacking: an attacker registers a victim's address with a password of their choice,
and the victim activates it by clicking the email that arrives in their own inbox.

### Revocation is immediate

"Session revocation takes effect within the access token lifetime" is met more strictly:
the session is read on every request, so revocation, suspension and role changes take
effect on the next request rather than at token expiry.

### Sessions also have an idle timeout

OWASP session guidance asks for an idle timeout as well as an absolute one. A session not
refreshed for 14 days (`SESSION_IDLE_TIMEOUT`) ends, inside its 30-day absolute lifetime.

### Cross-organization tests before organizations exist

Organizations arrive in phase 2. The "another organization" negative tests give users
memberships through `MembershipResolverRegistry`, the contract the organizations module
will implement, and prove that an administrator of another organization, and of the
owner's own, is refused. Phase 2 reruns them with real memberships.

### Step-up also guards ending another session

ACC-029 lists credential, MFA, payout, disbursement and export operations. OWASP ASVS 3.3.4
adds ending one of your other sessions, so that a stolen session cannot sign its owner out
of every other device. `DELETE /me/sessions/{id}` therefore needs a step-up; signing in
counts as one for five minutes, so the common case of revoking a lost device from a new
sign-in needs no extra prompt. Step-up is `POST /me/step-ups`; a password change is
`PUT /me/password` and needs the current password as well (ASVS 2.1.6).

### Two-step verification and staff endpoints

The prompt names the capabilities, not the routes. They are built as resources:

| Capability                        | Built                                                                         |
| --------------------------------- | ----------------------------------------------------------------------------- |
| Start TOTP enrolment              | `POST /me/mfa-factors` (pending until confirmed)                              |
| Confirm it with a first code      | `POST /me/mfa-factors/{factorId}/activations`                                 |
| List, remove                      | `GET /me/mfa-factors`, `DELETE /me/mfa-factors/{id}`                          |
| New recovery codes                | `POST /me/mfa-recovery-codes`                                                 |
| Finish signing in with the factor | `POST /auth/mfa-verifications`                                                |
| Suspend, reinstate                | `POST /admin/users/{userId}/suspensions`, `/reinstatements`                   |
| Grant, revoke a staff role        | `POST /admin/users/{userId}/platform-roles`, `DELETE …/platform-roles/{role}` |

`POST /auth/sessions` answers `202` with a challenge, not `201` with tokens, when the
account has an active second factor: no session exists until the second factor is given.

### Step-up uses the strongest factor the account has

Once two-step verification is on, `POST /me/step-ups` takes a code or a recovery code, and
refuses the password alone. A step-up weaker than the sign-in it stands in for would let a
stolen password plus a stolen session change the second factor.

### A staff authenticator is replaced, never removed

"Mandatory and non-removable" is read as: a staff account always has an active second
factor. Confirming a new authenticator replaces the old one in one transaction, which is
how staff change phones; removing the last one is refused. The database enforces the end
state with a deferred constraint trigger.

### Factor changes end other sessions

Confirming or removing an authenticator ends every other session on the account (OWASP
ASVS 5.0, 7.4.3), as a password change does. Not asked for by the prompt; it closes the
gap where a session opened before two-step verification survives it.

### Recovery codes are 120 bits, and replays are reported

Recovery codes are 24 characters, so that a keyed SHA-256 digest is enough under ASVS
2.6.2; shorter codes would need a slow, salted hash. A code that had already been accepted
and is presented again is refused, audited and reported to the person by email (ASVS
2.8.5).

### Staff actions are serialised, and support cannot act on staff

Staff actions on accounts run one at a time under an advisory lock, with the actor's
standing re-read, so two administrators cannot remove each other at once. A support agent
can suspend ordinary accounts, not staff ones. Both go beyond the prompt to keep the
platform from being left without an administrator.

### Consent and closure endpoints

| Capability                                | Built                                                     |
| ----------------------------------------- | --------------------------------------------------------- |
| See consent state                         | `GET /me/consents`, the latest decision per purpose       |
| See consent history                       | `GET /me/consent-records`, newest first, cursor paginated |
| Grant or withdraw marketing; accept terms | `POST /me/consent-records`, always a new record           |
| Close the account                         | `DELETE /me`, with a fresh step-up                        |

Location sharing is refused as an account-wide decision: INV-C makes it consented per
viewing, and the tracking module will record it. The terms and the privacy notice cannot
be withdrawn on their own; they end with the account.

### Closure reasons are an open set

ACC-037 names bookings, payments and disputes, none of which exist yet. Closure asks an
`AccountClosureBlockerRegistry` that those modules contribute to when they are built, and
answers `409 ACCOUNT_CLOSURE_BLOCKED` with every reason in `unmetConditions`, as
`AccountClosureBlocker` values. Identity's own reason is a held staff role, which only an
administrator may remove. The registry's contract is exported now so the frontend can
handle all four reasons from the start.

### Closure is immediate, and the person is told by email

The address is erased in the closing transaction, so the notice cannot look it up later.
It is queued in that transaction as `identity.account_closed`, the one outbox event whose
payload carries an address, and its row is deleted once the email is sent
(`eraseOnDelivery`). A new error code, `ACCOUNT_CLOSURE_BLOCKED`, and audit action,
`user.closed`, were added to the contracts.
