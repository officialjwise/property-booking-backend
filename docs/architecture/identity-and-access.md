# Identity and access

How accounts, credentials, sessions and authorization work, why they work that way, and
which test proves each property. Written for whoever maintains this code and for the
frontend engineer integrating with it.

Modules: `src/modules/identity` (who someone is) and `src/modules/authorization` (what
they may do). Requirements: ACC, ADM-001 to ADM-005, PLT-002, NFR-026.

## The model

**One account is one person.** Platform roles and organization memberships hang off the
account; there are no separate account types, because a person is often a guest, an owner
and an agency employee at once.

**Every request has a subject**: anonymous, a user, or (from phase 8) a partner. A user
subject carries the session, the account status, the roles held, the organization
memberships and how the session was authenticated. It is built on every request from the
database, never from token claims, so a revoked session, a suspension or a removed role
takes effect on the very next request.

**Staff roles are inert without a second factor.** A user subject's _effective_ roles are
its assigned roles only in a multi-factor (`aal2`) session; otherwise none. A staff role
exercised from a password-only session is what ACC-025 and ADM-002 exist to prevent, so
the subject model makes it impossible rather than checking for it.

## Flows

### Registration

```
POST /auth/registrations       { email }                   → 202 always
   (email) link to /verify-email#token=…, 15 minutes, single use
POST /auth/email-verifications { token, password, displayName,
                                 acceptedTermsVersion, acceptedPrivacyVersion, … } → 204
```

Registration reserves the address and nothing else. The password, profile and consents
are set when the emailed link is completed, by whoever controls the inbox.

Why not take the password at registration: an attacker can register a victim's address
first with a password of their choosing (account pre-hijacking). If the victim then clicks
the verification email, which arrives in their own inbox, they activate an account whose
password the attacker knows. Setting the password at verification removes the attack:
nothing anyone sets before proving inbox control survives.

The `202` is identical for a new, pending or existing address. The inbox owner receives
a verification link, or, for an existing account, a "someone tried to register" notice
sent at most once an hour per account. Both kinds are rate limited per account, so the
form cannot be used to flood an inbox, and every attempt on an existing account is
audited.

### Sign-in, refresh, sign-out

```
POST   /auth/sessions          { email, password }    → 201 { accessToken, … } + the pmtp_refresh cookie
                                                         202 { challengeToken, … } when a second factor is on
POST   /auth/mfa-verifications { challengeToken,
                                 code | recoveryCode } → 201 a multi-factor (aal2) session
POST   /auth/tokens            (the pmtp_refresh cookie) → 201 a new access token and cookie; the old one is spent
DELETE /me/sessions/current                           → 204, and the cookie cleared
GET    /me/sessions                                   → 200 live sessions, newest first
DELETE /me/sessions/{id}                              → 204 end another of your sessions
```

### Password reset, password change and step-up

```
POST /auth/password-resets               { email }                        → 202 always
   (email) link to /password-reset/confirm#token=…, 15 minutes, single use
POST /auth/password-resets/confirmations { token, newPassword }           → 204
POST /me/step-ups                        { password | code | recoveryCode } → 201 { stepUpValidUntil }
PUT  /me/password                        { currentPassword, newPassword } → 204
```

A reset ends every session; a change ends every session but the one making it. Both
void every outstanding link and sign-in challenge and email the account holder, through
one `CredentialReplacer`. Neither lifts a sign-in lock (ACC-016): someone who can read the
inbox has not thereby earned more guesses at the password.

**Step-up** opens a five-minute window in a session for the operations that need it:
changing a credential or a second factor, ending another session (ASVS 3.3.4, so a stolen
session cannot sign its owner out everywhere else), exporting personal data, granting or
revoking a staff role, and, from phase 7, payout beneficiaries and disbursements. Signing in
opens the same window. The proof is the strongest the account has: a code or recovery code
once two-step verification is on, the password before; offering the password alone to an
enrolled account is refused, uncounted. The re-authentication is throttled and counted
exactly like a sign-in, against the same identifier, so a stolen session is not an
unthrottled oracle. A password change needs both the step-up and the current password
(ASVS 2.1.6).

### Two-step verification

```
POST   /me/mfa-factors                            → 201 { factor, secret, otpauthUri }  pending
POST   /me/mfa-factors/{id}/activations  { code } → 201 { factor, recoveryCodes }       now active
GET    /me/mfa-factors                            → 200 the active and the pending factor
DELETE /me/mfa-factors/{id}                       → 204
POST   /me/mfa-recovery-codes                     → 201 { recoveryCodes, generatedAt }
```

All but the list need a fresh step-up.

- **TOTP** (RFC 6238) is written in `domain/totp.ts` and tested against the RFC's published
  vectors rather than taken from a library: SHA-1, six digits, thirty seconds, a 160-bit
  secret from the CSPRNG, labelled `<MFA_ISSUER>:<email>` in the authenticator.
- **Nothing changes until confirmed** (ACC-026). Enrolment creates a pending factor and
  shows its secret once; the first code from the app makes it active. Starting again
  supersedes a pending one.
- **Each code works once** (ACC-027). A code is accepted for its own thirty-second step and
  one step either side, and only for a step later than the last accepted, which a
  conditional update on `last_used_step` enforces even for simultaneous requests. The
  confirming code counts as used. A code that matches but was already used is a replay: it
  is refused, audited as `auth.mfa.code_replayed`, and the person is emailed (ASVS 2.8.5).
- **Secrets at rest.** The TOTP secret is sealed with AES-256-GCM under a key derived from
  `MFA_ENCRYPTION_KEY`, separate from the session secrets, with the factor and owner ids as
  associated data: a sealed secret copied onto another row will not open.
- **Recovery codes** (ACC-028). Ten, shown once, 24 characters of Crockford base32 (120
  bits, above ASVS 2.6.2's 112 for a fast hash), stored as HMAC-SHA-256 digests, each
  usable once. Typed in any case, with or without hyphens and spaces. Regenerating voids
  the earlier set.
- **One authenticator per person.** Confirming a new one replaces the active one in the
  same transaction, so a person is never without one in between. Confirming issues a
  fresh set of recovery codes and ends every other session; removing the active factor
  discards the recovery codes and ends every other session (ASVS 5.0 7.4.3). Every change
  is audited and the person emailed.
- **Signing in** (ACC-030). With an active factor, a correct password answers `202` with a
  five-minute challenge and opens no session. The password attempt is settled
  `mfa_challenged`, which does not reset the identifier's failure count, so knowing the
  password buys nothing against the lock. Each answer is throttled and counted like a
  password; a challenge dies after five wrong answers; only the newest challenge for an
  account is live; a password reset kills it. A code or recovery code is spent only if a
  session is opened with it.
- **Staff** (ACC-025, ADM-002). Staff roles take effect only in a multi-factor (`aal2`)
  session. A role can be granted only to an account with an active factor, and a staff
  member cannot remove their last one; they replace it instead. The database holds both
  rules too: a trigger on `user_platform_roles`, and a deferred constraint trigger on
  `mfa_factors` that checks the account as the transaction leaves it, so a replacement
  passes and a removal does not.

### Staff actions on accounts

```
POST   /admin/users/{userId}/suspensions       { reason } → 201  administrator, support agent
POST   /admin/users/{userId}/reinstatements    { reason } → 201  administrator, support agent
POST   /admin/users/{userId}/platform-roles    { role }   → 201  administrator, step-up
DELETE /admin/users/{userId}/platform-roles/{role}        → 204  administrator, step-up
```

- Each needs an effective role, so a multi-factor session; refuses the actor's own
  account, so nobody suspends themselves out of review or promotes themselves; and is
  closed to an impersonating support agent. A support agent may restrict ordinary
  accounts but not a staff account, which answers to administrators alone.
- **Suspension** (ACC-038) ends every session and voids every outstanding emailed link and
  sign-in challenge, so it takes effect on the next request. Sign-in is then refused with
  `ACCOUNT_SUSPENDED`, shown only after a correct password. Reinstatement is only from
  suspended: pending to active is verification, never a staff action.
- **One at a time.** Staff actions take a transaction-scoped advisory lock and re-read the
  actor's status and roles under it, so two administrators cannot suspend or demote each
  other at the same moment and leave nobody in charge.
- Each is audited with the actor, the reason or role, and the source address, and the
  person acted on is emailed. The reason is never shown to them.

### Consent

```
GET  /me/consents                                             → 200 latest decision per purpose
GET  /me/consent-records                                      → 200 every decision, newest first
POST /me/consent-records { purpose, decision, noticeVersion } → 201 one more record
```

- **A record per decision** (ACC-032): purpose, decision, lawful basis, notice version,
  time, how it was captured, and the request's correlation id. Registration writes the
  first ones.
- **Append-only** (ACC-034). A trigger refuses `UPDATE` and `DELETE` on `consent_records`;
  a withdrawal is a new record beside the grant. The current decision is the latest by
  insertion order (an identity column), never by timestamp, and decisions on one account
  are recorded one at a time under its lock.
- **Marketing is separate** (ACC-033). Each purpose rests on one lawful basis. Marketing by
  email rests on consent and can be granted and withdrawn here, without touching the
  service; the database refuses marketing on any other basis.
- **Marketing by SMS is retired** (CR-002; the product owner, 2026-12-18). Nobody is
  asked: registration has no `marketingSmsConsent`, `GET /me/consents` no `marketingSms`,
  and `POST /me/consent-records` refuses `marketing_sms` with `422`. The database refuses
  a new grant (`consent_records_sms_retired`, `NOT VALID` so that it leaves every earlier
  record alone). A decision made before then stays in `GET /me/consent-records`, as
  `RetiredConsentPurpose.MarketingSms`, because a consent history is evidence. The phone
  number stays on the account: it is a contact detail, not a channel. The terms (contract) and
  the privacy notice (legal obligation) can be accepted again at the version in force,
  which moves the account's accepted version on, but end only with the account.
- **Location sharing is not an account setting.** It is agreed per viewing, by the
  tracking module, and ends with the viewing (INV-C).
- Every decision names the notice version in force (`GET /legal-notices`), and every
  grant and withdrawal is audited (PLT-002).

### Closing an account

```
DELETE /me → 204   (fresh step-up)
           → 409 ACCOUNT_CLOSURE_BLOCKED, unmetConditions: every reason
```

**Refused while anything stands in the way** (ACC-037). Reasons come from an open
registry, `AccountClosureBlockerRegistry`, which each module contributes to from its own
`onModuleInit`; the checks run inside the closure's transaction, under the account lock.
Identity contributes `staff_role`; bookings, payments and disputes contribute
`active_booking`, `open_payment` and `open_dispute` when those modules exist. Every reason
is returned, not just the first.

**Otherwise, in one transaction** (ACC-036): marketing consent still granted is withdrawn
as new records, a grant of the retired SMS purpose included; every session ends and loses its device and address; every emailed link
and sign-in challenge is voided; the credential is deleted, second factors lose their
secrets and recovery codes go; and the account row is anonymised. The address is then free
to register again, as a new account with a new id. The database refuses a closed account
that keeps its email, name or phone (`users_closed_is_anonymised`), and refuses a
credential ever being attached to it again.

**The person is told.** Closure needs only a session and a fresh step-up, so a stolen
session could close an account and free its address. The closing transaction therefore
queues `identity.account_closed` in the outbox, carrying the address it is about to erase,
and the relay emails it after commit. The row is published with `eraseOnDelivery`: once
its handler has run, the relay deletes it instead of marking it delivered, so the address
lasts exactly as long as the delivery. A send that fails keeps the row, and the address,
for the retry. A refused closure rolls back and queues nothing.

| Kept after closure                                                                                           | Why                                                                                        |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| The account row: id, status, locale, time zone, accepted notice versions and times, created and closed times | Bookings, payments and audit entries reference the id; nothing in it identifies the person |
| Consent records                                                                                              | Proof of what processing rested on, and when it ended                                      |
| Audit events, with source addresses                                                                          | Append-only by design (ADM-005): the security and legal record                             |
| Sign-in attempts: a keyed digest of the address, the source address, the outcome                             | Throttling and investigation; to be purged on a schedule, not yet built                    |
| Sessions (revoked, no device or address), factors (no secret), spent tokens (digests)                        | The audit trail refers to them; none can authenticate anyone                               |
| Booking, payment and dispute records, from their phases                                                      | Financial and legal retention; they hold the id, not the person's details                  |
| The closure notice's outbox row, with the address, until the email is sent                                   | Delivery; the relay deletes the row once sent. A dead letter keeps it for an operator      |

## Tokens and lifetimes

| Thing         | Form                                                        | Lifetime                                  |
| ------------- | ----------------------------------------------------------- | ----------------------------------------- |
| Access token  | HS256 JWT: `iss`, `aud`, `typ`, `sub`, `sid`, `iat`, `exp`  | 15 minutes, never beyond its session      |
| Refresh token | `version ‖ session ‖ generation ‖ HMAC`, opaque, single use | until the session ends                    |
| Session       | a row: the refresh-token family                             | 30 days absolute; 14 days idle            |
| Emailed link  | 256-bit token, derived from its row id under a server key   | 15 minutes, single use; DB refuses longer |
| MFA challenge | 256-bit token, derived like an emailed link; digest stored  | 5 minutes, single use, five wrong answers |
| TOTP secret   | 160 bits, AES-256-GCM sealed, bound to its row              | until the factor is replaced or removed   |
| Recovery code | 120 bits; a keyed SHA-256 digest is stored                  | single use; until regenerated             |

**Refresh rotation.** The session row stores only the current generation. Rotation is a
conditional `UPDATE ... WHERE refresh_generation = presented`, so of any number of
concurrent requests with one token exactly one succeeds. A token whose MAC verifies but
whose generation is behind the row's was already used: that is reuse. The family is
revoked, the event audited, and the account holder emailed. A token whose MAC fails is
noise and changes nothing, so knowing a session id is not enough to sign someone out.

**No secrets at rest.** The refresh token is a MAC, so nothing secret is stored for it.
Emailed tokens are stored as SHA-256 digests; the email itself is sent by an outbox
handler after commit, which rebuilds the token from the row id under a server key, so
neither the token table nor the outbox ever holds a token.

**The refresh token is a cookie, never a field** (2026-12-18, the product owner). Sign-in,
`POST /auth/mfa-verifications` and `POST /auth/tokens` set `pmtp_refresh`; no body carries
the token, and `POST /auth/tokens` takes no body. The cookie is:

- `HttpOnly`, so no script on the page, its own or an injected one, can read it;
- `Secure`; browsers count `http://localhost` as secure, so development works;
- `SameSite=Strict`. The frontend (`bytebeaconenterprise.com`) and the API
  (`api.bytebeaconenterprise.com`) are one site, so its own requests carry it and nothing
  another site starts does. `SameSite=None` is not needed and not used;
- host-only, with no `Domain`, so it is sent to the API alone, never to the frontend's host
  or any other name under the site, previews included;
- `Path=/api/v1/auth`, so no other request carries it, the WebSocket included.

A page on another site, `abode-kappa.vercel.app` or `localhost` calling staging included, is
cross-site: the browser never sends it the cookie, so its session lasts one access token,
about 15 minutes. Develop against a local API, or a preview on the site's own domain.

**And the API refuses another site itself** (ACC-024, 2026-12-18). The three routes that
set or read the cookie (`POST /auth/sessions`, `POST /auth/mfa-verifications` and
`POST /auth/tokens`) carry `RefuseCrossSiteGuard`, which answers
`403 CROSS_SITE_REQUEST_REFUSED` before the body or the cookie is read when the browser
names a page the API does not trust. That is an `Origin` neither in `CORS_ORIGINS` (exact,
or by its preview pattern) nor the API's own, `Origin: null` included, or
`Sec-Fetch-Site: cross-site` with no `Origin`. A browser sets both headers and no script can
change them. `SameSite=Strict` already keeps the cookie off another site's requests; the
guard does not rely on the browser honouring it, and also refuses a sibling under the same
site that `SameSite` would let by. A request naming no origin comes from a client that is
not a browser, holds its own cookies and cannot be tricked into sending them, so it passes.
No other route reads a cookie: everything else authenticates by the bearer token, which a
browser never attaches by itself. `refresh-cookie-surface.spec.ts` holds both to that.

**Client guidance.** Send `Authorization: Bearer <accessToken>`, and keep the access token
in memory. Make sign-in, the second factor, refresh and sign-out with
`credentials: 'include'`, or the browser neither stores nor sends the cookie. On
`401 TOKEN_EXPIRED`, refresh. Never send two refreshes at once: the second is
indistinguishable from a replay and ends the session. On `401 TOKEN_REUSE_DETECTED`,
`UNAUTHENTICATED` or `REFRESH_COOKIE_MISSING` from a refresh, sign in again.
`403 CROSS_SITE_REQUEST_REFUSED` means the page's origin is not one the API trusts: a
configuration fault to fix, not a reason to retry. All token
responses carry `Cache-Control: no-store`.

## Sign-in throttling and lockout

| Key            | Free failures | Progressive delay | Lock                        |
| -------------- | ------------- | ----------------- | --------------------------- |
| Identifier     | 3             | 1s, 2s, 4s … 32s  | at 10 failures, 15 minutes  |
| Source address | 20 (config)   | 1s, doubling      | at 100 (config), 15 minutes |

- Counted per identifier **whether or not the account exists**, so a lock reveals nothing.
- A delay answers `429` with `Retry-After`; an identifier lock answers `423 ACCOUNT_LOCKED`.
- The lock is computed from recorded failures, not stored as a flag, so nothing (a
  password reset included, ACC-016) can lift it early. A successful sign-in resets the
  identifier's count; nothing resets an address's.
- Failures are recorded in Postgres. A lock in Redis would evaporate on a restart and hand
  an attacker a fresh set of guesses.
- **Concurrency.** Each attempt is recorded as `in_progress` before the check, and
  attempts in flight hold others back. Of any number of parallel guesses on a fresh
  identifier, at most four reach the password check. In-flight attempts only ever delay,
  by one second; locks and delay lengths come from settled failures alone.

**Uniform failure (ACC-014).** An unknown address, a wrong password and an unverified
account take one path: a throttle reservation, one account lookup, one Argon2id
verification of the same cost (against a dummy hash when there is no credential), one
settled attempt, one audit entry, and the same `401 INVALID_CREDENTIALS` body.

## Concurrency

Every check-then-act in this module is closed by the database, not by timing.

| Operation                      | Mechanism                                                                                                    |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Two registrations, one address | `INSERT ... ON CONFLICT DO NOTHING`, then `SELECT ... FOR UPDATE`                                            |
| Emailed link used twice        | conditional `UPDATE` on `consumed_at IS NULL`                                                                |
| Refresh token used twice       | conditional `UPDATE` on the generation                                                                       |
| Parallel password guesses      | attempt reserved before the throttle check                                                                   |
| Sign-in racing a reset/suspend | session opened under account locks, status and credential re-checked                                         |
| Revocation racing anything     | conditional `UPDATE` on `status = 'active'`; idempotent                                                      |
| One TOTP code, twice           | conditional `UPDATE` on `last_used_step < step`                                                              |
| Two answers to one challenge   | the challenge row is locked; the second finds it spent                                                       |
| Role grant and factor removal  | both lock the user row; the use-case re-reads roles under it; DB triggers re-check, the factor one at commit |
| Staff acting on each other     | staff-actions advisory lock; the actor's standing re-read under it                                           |
| Two consent decisions at once  | the account row is locked; an identity column orders them                                                    |
| Closure racing a sign-in       | both lock the user row; sign-in re-reads the status and refuses                                              |

**Lock order.** Staff actions take the staff-actions advisory lock first. Every
transaction that changes an account then locks the user row, then anything belonging to
it (credential, tokens, factors), through `application/shared/account-locks.ts`. One order
everywhere means two transactions can never wait on each other in opposite orders, which
is the only way they could deadlock.

**Decide on the state as it is now.** A request is authenticated when it arrives; a
decision that must hold against concurrent change is made again under the lock, against
the subject's status and roles re-read there (`application/shared/current-standing.ts`).

## Authorization

Every use-case calls `AuthorizationService.ensure(subject, action, resource)` against the
specific resource it loaded, before it acts. The decision is a pure function, `evaluate`,
over an explicit policy table split by product area (`domain/policies/*.policies.ts`),
written from shared rules (`domain/policies/rules.ts`). There is no permissions library.

- **Closed by default.** Every route requires a session unless marked `@Public()`. Every
  action must have a policy or the code does not compile.
- **Existence is concealed.** Acting on another person's session, factor or consent record
  answers `404`, exactly as for one that does not exist. The administration area is not
  concealed: its refusals are `403`, given before any account is looked up, so they say
  nothing about whether the account exists.
- **Guards reject early, never decide alone.** `@Roles()` and `@RequireStepUp()` refuse a
  request before it reaches the use-case; the use-case's policy applies the same rule to
  the specific resource.
- **Organization roles stay in their lane.** An organization administrator has no
  authority over a member's personal account, sessions or factors.
- **Tenant scoping** is in the data access layer, `TenantScopedRepository`. See ADR-0008.

## OWASP alignment

Each line names the control, where it lives, and the test that would fail without it.

| OWASP reference                                  | Control                                                                   | Evidence                                                                           |
| ------------------------------------------------ | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| ASVS 2.1.1–2.1.9, Authentication CS              | 12–128 characters, no composition rules, breach corpus, NFKC              | `domain/password-policy.spec.ts`                                                   |
| ASVS 2.4.1, Password Storage CS                  | Argon2id 19 MiB/t2/p1, scrypt fallback, rehash on sign-in                 | `infrastructure/password-hashers.spec.ts`                                          |
| ASVS 2.2.1, Credential Stuffing CS               | per-identifier and per-address throttling, race-proof                     | `integration/identity-lockout.spec.ts`                                             |
| ASVS 2.2.1 (account lockout DoS)                 | temporary lock only; progressive delay first                              | `domain/login-throttle.spec.ts`                                                    |
| Authentication CS (enumeration)                  | uniform response and timing; registration answers 202 for all             | `e2e/identity-uniform-failure.e2e-spec.ts`, registration                           |
| ASVS 2.5.x, Forgot Password CS (links)           | single use, 15 minutes, digest only, URL fragment, configured origin      | `integration/identity-registration.spec.ts`                                        |
| ASVS 2.1.6 (change needs the current password)   | `PUT /me/password` takes the current password as well as a step-up        | `integration/identity-credentials.spec.ts`                                         |
| ASVS 2.5.x, Forgot Password CS (reset)           | uniform 202, per-account cooldown, ends sessions, notifies, no lock lift  | `integration/identity-credentials.spec.ts`, `e2e/identity-credentials.e2e-spec.ts` |
| ASVS 3.3.4 and 2.4 (re-authentication)           | step-up before ending another session or changing a credential, throttled | `integration/identity-credentials.spec.ts`, `e2e/identity-credentials.e2e-spec.ts` |
| ASVS 3.2.1, Session Management CS (fixation)     | fresh server-generated session per sign-in                                | `integration/identity-sessions.spec.ts`                                            |
| ASVS 3.3.1–3.3.2 (timeouts)                      | 15-minute access, 14-day idle, 30-day absolute                            | `integration/identity-sessions.spec.ts`                                            |
| ASVS 3.3.4 (view and end sessions)               | `GET /me/sessions`, `DELETE /me/sessions/{id}`                            | `e2e/identity-journey.e2e-spec.ts`                                                 |
| ASVS 3.5.x, JWT CS                               | HS256 pinned, `aud`/`iss`/`exp` checked, `none` refused                   | `application/sessions/access-token.service.spec.ts`                                |
| OAuth 2.0 Security BCP (refresh tokens)          | rotation, single use, reuse revokes the family and alerts the user        | `integration/identity-sessions.spec.ts`                                            |
| ASVS 4.1.1–4.1.5, Authorization CS               | deny by default, decision in the use-case, per resource                   | `domain/evaluate.spec.ts`, `e2e/identity-authorization`                            |
| ASVS 4.2.1, IDOR                                 | another person's resource answers 404                                     | `e2e/identity-authorization.e2e-spec.ts`                                           |
| ASVS 5.1.2, Mass Assignment CS                   | DTO allowlists; unknown fields rejected                                   | `e2e/identity-journey.e2e-spec.ts`                                                 |
| ASVS 7.1.1, Logging CS                           | redaction list includes every token and secret field                      | `common/logging/redaction.spec.ts`                                                 |
| ASVS 7.2.1, Logging CS                           | every authentication event audited, with source address                   | `integration/identity-lockout.spec.ts`                                             |
| ASVS 8.3.4, REST Security CS                     | `no-store`, `nosniff`, `frame-ancestors 'none'`, `no-referrer`, HSTS      | `e2e/api-contract.e2e-spec.ts`                                                     |
| ASVS 2.8.1, 2.8.3, 2.8.4 (time-based OTP)        | RFC 6238 tested against its vectors; one step of drift; each step once    | `domain/totp.spec.ts`, `integration/identity-mfa.spec.ts`                          |
| ASVS 2.8.5 (OTP replay)                          | a replayed code is refused, audited, and the person emailed               | `integration/identity-mfa.spec.ts`                                                 |
| ASVS 2.6.1–2.6.3 (look-up secrets)               | recovery codes: 120 bits from the CSPRNG, single use, keyed digests only  | `domain/recovery-codes.spec.ts`, `integration/identity-mfa.spec.ts`                |
| ASVS 6.2.x, 6.4.x (secrets at rest)              | TOTP secrets AES-256-GCM under their own key, bound to their row          | `infrastructure/secret-box.spec.ts`, `integration/identity-mfa.spec.ts`            |
| ASVS 5.0 7.4.3 (sessions after a factor change)  | confirming or removing an authenticator ends every other session          | `integration/identity-mfa.spec.ts`                                                 |
| ASVS 4.3.1 (administrative interfaces)           | staff roles effective only with two factors; a role needs a factor        | `domain/evaluate.spec.ts`, `integration/identity-administration.spec.ts`           |
| ASVS 4.1.3, Authorization CS (least privilege)   | no staff action on oneself; support cannot act on staff; serialised       | `domain/evaluate.spec.ts`, `e2e/identity-authorization.e2e-spec.ts`                |
| ASVS 8.3.2 (removing personal data on request)   | closure anonymises at once, keeps what law and the ledger need            | `integration/identity-closure.spec.ts`                                             |
| ASVS 8.3.3, User Privacy Protection CS (consent) | opt-in marketing, a record per decision, withdrawal as a new record       | `integration/identity-consent.spec.ts`, `integration/identity-schema.spec.ts`      |

## Trade-offs, stated

- **A lock can be used to keep someone out for fifteen minutes.** That is the cost of a
  lock; progressive delay comes first, and the lock is temporary.
- **The breach corpus is offline and bounded**: 30,399 breach-derived passwords of twelve
  characters or more. A remote range query (Have I Been Pwned) would be broader and puts a
  third party on the sign-up path; it can sit behind the same port later.
- **`trust proxy` is one hop.** Behind exactly one load balancer the client address is
  right. Deployed with no proxy, a client could forge `X-Forwarded-For` and dodge the
  per-address limit; the per-identifier limit does not depend on the address.
- **More than four simultaneous sign-ins to one account** are asked to retry a second
  later. The throttle cannot tell a burst of guesses from a burst of honest sign-ins.
- **No CAPTCHA or device binding.** Out of scope for phase 1; the throttles bound the rate.
- **Losing the authenticator and every recovery code locks a person out.** There is no
  staff path yet to remove someone's second factor after proving who they are (ASVS
  2.5.7). It needs an identity-proofing procedure, which the verification work of a later
  phase can supply; until then such a case goes to engineering.
- **A staff role is inert in the session that set up two-step verification.** That session
  was opened with a password alone and stays `aal1`; signing in again with both factors
  makes the role usable. Upgrading a session in place would blur what `aal2` means.
- **Only the newest sign-in challenge is live.** Two devices signing in to one account at
  the same moment race, and the slower is asked to start again.
- **TOTP uses SHA-1**, because every authenticator app supports it. HMAC-SHA-1 is not
  touched by SHA-1's collision weakness.
- **A dead closure notice keeps the address.** If the email still fails after eight
  attempts, the outbox row goes `dead` with its payload, so an operator can send it again.
  Until someone resolves it, the address is held there. Dead letters are rare and alerted
  on (`backlog().dead`); a purge for them is not built yet.
- **There is no data export yet.** `personal_data.export` exists as an action, with a
  step-up requirement, so the route can be added without a policy change.
- **`MFA_ENCRYPTION_KEY` cannot rotate yet.** Sealed secrets carry a `v1` prefix, so a `v2`
  key can be introduced and secrets re-sealed on use; until that exists, changing the key
  strands every enrolled authenticator.
