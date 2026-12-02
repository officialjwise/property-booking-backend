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
POST   /auth/sessions        { email, password }  → 201 { accessToken, refreshToken, … }
POST   /auth/tokens          { refreshToken }     → 201 a new pair; the old refresh token is spent
DELETE /me/sessions/current                       → 204
GET    /me/sessions                               → 200 live sessions, newest first
DELETE /me/sessions/{id}                          → 204 end another of your sessions
```

### Password reset, password change and step-up

```
POST /auth/password-resets               { email }                        → 202 always
   (email) link to /password-reset/confirm#token=…, 15 minutes, single use
POST /auth/password-resets/confirmations { token, newPassword }           → 204
POST /me/step-ups                        { password }                     → 201 { stepUpValidUntil }
PUT  /me/password                        { currentPassword, newPassword } → 204
```

A reset ends every session; a change ends every session but the one making it. Both
void every outstanding link and sign-in challenge and email the account holder, through
one `CredentialReplacer`. Neither lifts a sign-in lock (ACC-016): someone who can read the
inbox has not thereby earned more guesses at the password.

**Step-up** opens a five-minute window in a session for the operations that need it:
changing a credential, ending another session (ASVS 3.3.4, so a stolen session cannot sign
its owner out everywhere else), exporting personal data, and, from phase 7, payout
beneficiaries and disbursements. Signing in opens the same window. The re-authentication
is throttled and counted exactly like a sign-in, against the same identifier, so a stolen
session is not an unthrottled password oracle. A password change needs both the step-up
and the current password (ASVS 2.1.6).

## Tokens and lifetimes

| Thing         | Form                                                        | Lifetime                                  |
| ------------- | ----------------------------------------------------------- | ----------------------------------------- |
| Access token  | HS256 JWT: `iss`, `aud`, `typ`, `sub`, `sid`, `iat`, `exp`  | 15 minutes, never beyond its session      |
| Refresh token | `version ‖ session ‖ generation ‖ HMAC`, opaque, single use | until the session ends                    |
| Session       | a row: the refresh-token family                             | 30 days absolute; 14 days idle            |
| Emailed link  | 256-bit token, derived from its row id under a server key   | 15 minutes, single use; DB refuses longer |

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

**Client guidance.** Send `Authorization: Bearer <accessToken>`. On `401 TOKEN_EXPIRED`,
refresh. Never send two refreshes at once: the second is indistinguishable from a replay
and ends the session. On `401 TOKEN_REUSE_DETECTED`, sign in again. Keep the refresh token
out of `localStorage`: in memory with rotation, a platform keystore on mobile, or behind a
backend-for-frontend. All token responses carry `Cache-Control: no-store`.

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

| Operation                      | Mechanism                                                            |
| ------------------------------ | -------------------------------------------------------------------- |
| Two registrations, one address | `INSERT ... ON CONFLICT DO NOTHING`, then `SELECT ... FOR UPDATE`    |
| Emailed link used twice        | conditional `UPDATE` on `consumed_at IS NULL`                        |
| Refresh token used twice       | conditional `UPDATE` on the generation                               |
| Parallel password guesses      | attempt reserved before the throttle check                           |
| Sign-in racing a reset/suspend | session opened under account locks, status and credential re-checked |
| Revocation racing anything     | conditional `UPDATE` on `status = 'active'`; idempotent              |

**Lock order.** Every transaction that changes an account locks the user row first, then
anything belonging to it (credential, tokens, factors), through
`application/shared/account-locks.ts`. One order everywhere means two transactions can
never wait on each other in opposite orders, which is the only way they could deadlock.

## Authorization

Every use-case calls `AuthorizationService.ensure(subject, action, resource)` against the
specific resource it loaded, before it acts. The decision is a pure function, `evaluate`,
over an explicit policy table split by product area (`domain/policies/*.policies.ts`),
written from shared rules (`domain/policies/rules.ts`). There is no permissions library.

- **Closed by default.** Every route requires a session unless marked `@Public()`. Every
  action must have a policy or the code does not compile.
- **Existence is concealed.** Acting on another person's session, factor or consent record
  answers `404`, exactly as for one that does not exist.
- **Guards reject early, never decide alone.** `@Roles()` and `@RequireStepUp()` refuse a
  request before it reaches the use-case; the use-case's policy applies the same rule to
  the specific resource.
- **Organization roles stay in their lane.** An organization administrator has no
  authority over a member's personal account, sessions or factors.
- **Tenant scoping** is in the data access layer, `TenantScopedRepository`. See ADR-0008.

## OWASP alignment

Each line names the control, where it lives, and the test that would fail without it.

| OWASP reference                                | Control                                                                   | Evidence                                                                           |
| ---------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| ASVS 2.1.1–2.1.9, Authentication CS            | 12–128 characters, no composition rules, breach corpus, NFKC              | `domain/password-policy.spec.ts`                                                   |
| ASVS 2.4.1, Password Storage CS                | Argon2id 19 MiB/t2/p1, scrypt fallback, rehash on sign-in                 | `infrastructure/password-hashers.spec.ts`                                          |
| ASVS 2.2.1, Credential Stuffing CS             | per-identifier and per-address throttling, race-proof                     | `integration/identity-lockout.spec.ts`                                             |
| ASVS 2.2.1 (account lockout DoS)               | temporary lock only; progressive delay first                              | `domain/login-throttle.spec.ts`                                                    |
| Authentication CS (enumeration)                | uniform response and timing; registration answers 202 for all             | `e2e/identity-uniform-failure.e2e-spec.ts`, registration                           |
| ASVS 2.5.x, Forgot Password CS (links)         | single use, 15 minutes, digest only, URL fragment, configured origin      | `integration/identity-registration.spec.ts`                                        |
| ASVS 2.1.6 (change needs the current password) | `PUT /me/password` takes the current password as well as a step-up        | `integration/identity-credentials.spec.ts`                                         |
| ASVS 2.5.x, Forgot Password CS (reset)         | uniform 202, per-account cooldown, ends sessions, notifies, no lock lift  | `integration/identity-credentials.spec.ts`, `e2e/identity-credentials.e2e-spec.ts` |
| ASVS 3.3.4 and 2.4 (re-authentication)         | step-up before ending another session or changing a credential, throttled | `integration/identity-credentials.spec.ts`, `e2e/identity-credentials.e2e-spec.ts` |
| ASVS 3.2.1, Session Management CS (fixation)   | fresh server-generated session per sign-in                                | `integration/identity-sessions.spec.ts`                                            |
| ASVS 3.3.1–3.3.2 (timeouts)                    | 15-minute access, 14-day idle, 30-day absolute                            | `integration/identity-sessions.spec.ts`                                            |
| ASVS 3.3.4 (view and end sessions)             | `GET /me/sessions`, `DELETE /me/sessions/{id}`                            | `e2e/identity-journey.e2e-spec.ts`                                                 |
| ASVS 3.5.x, JWT CS                             | HS256 pinned, `aud`/`iss`/`exp` checked, `none` refused                   | `application/sessions/access-token.service.spec.ts`                                |
| OAuth 2.0 Security BCP (refresh tokens)        | rotation, single use, reuse revokes the family and alerts the user        | `integration/identity-sessions.spec.ts`                                            |
| ASVS 4.1.1–4.1.5, Authorization CS             | deny by default, decision in the use-case, per resource                   | `domain/evaluate.spec.ts`, `e2e/identity-authorization`                            |
| ASVS 4.2.1, IDOR                               | another person's resource answers 404                                     | `e2e/identity-authorization.e2e-spec.ts`                                           |
| ASVS 5.1.2, Mass Assignment CS                 | DTO allowlists; unknown fields rejected                                   | `e2e/identity-journey.e2e-spec.ts`                                                 |
| ASVS 7.1.1, Logging CS                         | redaction list includes every token and secret field                      | `common/logging/redaction.spec.ts`                                                 |
| ASVS 7.2.1, Logging CS                         | every authentication event audited, with source address                   | `integration/identity-lockout.spec.ts`                                             |
| ASVS 8.3.4, REST Security CS                   | `no-store`, `nosniff`, `frame-ancestors 'none'`, `no-referrer`, HSTS      | `e2e/api-contract.e2e-spec.ts`                                                     |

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
