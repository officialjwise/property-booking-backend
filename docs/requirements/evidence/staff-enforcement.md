# Staff enforcement: two-step verification resets and direct take-downs

2026-12-18. The third of six pull requests for the super-administrator controls the
product owner asked for, and the first with enforcement in it. It carries a migration
(`1797610000000-StaffMfaResetsAndTakedownCodes`) and an additive contract change.

| Requirement | Status        | What this slice built                                                       |
| ----------- | ------------- | --------------------------------------------------------------------------- |
| ACC-030     | `verified`    | A staff reset of two-step verification, by two people                       |
| ADM-019     | `in-progress` | Withdrawing a listing at once, with a required reason code                  |
| ADM-022     | `in-progress` | A take-down's notice carries its category and the decision to appeal        |
| ADM-023     | `in-progress` | A direct take-down is reversed as any take-down is: an appeal overturned it |

## Resetting someone's two-step verification (ACC-030)

The phase 1 gap: a person who lost both their authenticator and their recovery codes was
locked out for good. Staff can now reset it. Whoever can reset it can take the account
over, so the product owner set the conditions: a fresh re-authentication by the staff
member, an audit row naming who did it and why, a notice to the account's own address, a
test that each of those happens, and never a silent reset.

**The specification asks for more than the brief, and the slice builds the more.** ACC-030
reads "Staff MFA reset shall require an out-of-band identity check by a different
administrator, and shall be audited". So a reset takes two people:

1. An administrator or support agent asks: `POST /admin/users/{userId}/mfa-resets`, with a
   reason. Nothing on the account changes. The owner is emailed at once, so a request made
   for someone impersonating them does not wait a day unnoticed.
2. A platform administrator who did not ask, having checked the person's identity by a
   route other than the account, completes it: `POST /admin/mfa-resets/{resetId}/approvals`,
   saying how the identity was checked. In one transaction every second factor is removed
   and its secret erased, the recovery codes are discarded, every session ends, the audit
   trail records the asker, the completer, the reason and the check, and the owner is
   emailed.

Any administrator, or a support agent for an ordinary account, may refuse a waiting
request, the asker included, which withdraws it; the owner is told that too. A request
nobody completes within a day lapses, and is read as `expired` from that instant.

| Condition                                  | Where it is held                                                                                                                                        | Proof                                                                                                        |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Two people                                 | Policy: `isNotSelf` on the asker and the person. Database: `mfa_reset_requests_two_people`                                                              | `staff-mfa-reset.e2e-spec.ts` (never the asker), `identity-administration.spec.ts` (refused by the database) |
| An out-of-band identity check, stated      | `identityCheck` is required. Database: `mfa_reset_requests_checked`                                                                                     | the same two                                                                                                 |
| A fresh re-authentication, for both people | `STEP_UP_ACTIONS` holds `mfa_reset.request` and `mfa_reset.approve`; `@RequireStepUp` on both routes                                                    | `staff-mfa-reset.e2e-spec.ts` (a fresh step-up for each), `administration.policies.spec.ts`                  |
| Audited, with who and why                  | `AuditAction.AuthMfaResetRequested`, `AuthMfaReset`, `AuthMfaResetRefused`, each with the reason in the trail's own column, in the change's transaction | `staff-mfa-reset.e2e-spec.ts`                                                                                |
| Told at the account's own address          | `SecurityNotice.MfaResetRequested`, `MfaReset`, `MfaResetRefused`, through the outbox in the change's transaction                                       | `staff-mfa-reset.e2e-spec.ts` (two notices for a reset, two for a refusal)                                   |
| Never silent                               | The audit row and the notice are written by `StaffActions.record` in the transaction that resets; neither can commit without the other                  | `staff-mfa-reset.e2e-spec.ts`                                                                                |
| In time                                    | A day. Database: `mfa_reset_requests_in_time`                                                                                                           | `staff-mfa-reset.e2e-spec.ts` (lapses), `identity-administration.spec.ts`                                    |
| One at a time                              | Database: `mfa_reset_requests_one_pending`; the staff-actions lock serialises the rest                                                                  | `identity-administration.spec.ts` (two administrators completing it at once: one does)                       |

**What the platform cannot see.** The out-of-band check happens on a call or at a desk.
The platform records the second administrator's statement of it, and refuses a completion
without one. It cannot observe the call. ACC-030's verification method is a
demonstration, and the test demonstrates every part the platform can enforce.

**A staff account is refused.** Its roles depend on its second factor, and
`mfa_factors_staff_keep_one` refuses to remove that factor while it holds one. An
administrator takes the roles away first, with its own step-up and audit row. A grant
racing a reset is proven in both orders: whichever wins, no staff role stands without a
second factor (`identity-administration.spec.ts`).

**Impersonation.** None of these actions is open to a support agent impersonating anyone
(`isNotImpersonated`), and ADM-026 forbids an impersonated session from changing MFA. The
impersonation slice must keep it so.

## Direct take-downs (ADM-019, ADM-022, ADM-023)

`POST /moderation-takedowns` takes published content down at once, without waiting for
a report: a listing, a profile, or anything else moderators act on. Moderators and
platform administrators may, in person. It is recorded as the decision a moderator makes
on a flag, so everything that follows a take-down follows this one:

- `content_takedowns` hides it from every public surface the moment the request answers,
  and the take-down hooks purge the search index in the same transaction (SEA-027);
- `moderation.content_taken_down` withdraws a listing, and the organization is told the
  reason and its category (ADM-022);
- its administrators may appeal it once, at `POST /moderation-decisions/{decisionId}/appeals`,
  to a moderator other than whoever took it down. Overturned, it is restored by a
  `restore` decision recorded beside it, and the listing may publish again (ADM-023).

An open report of the same content is decided by it, so no moderator later decides a flag
about content already down.

Content taken down is refused a second time. A listing is no longer public the moment it
is taken down, so it is not found (404), as it would not be for a report. A profile is still
there, and is refused as already down (409); so is an image until its removal is delivered.

**Every take-down now carries a category** (ADM-019: "each with a required reason code").
A direct take-down states one; a take-down on a report is told under the worst of the
reports' reasons, the one its severity comes from (`worstReason`). The database requires
it of every take-down from now on (`moderation_decisions_takedown_coded`). The constraint
is `NOT VALID`: the take-downs decided before today were told without one, and a decision
is a record, never edited. Never `VALIDATE` it. The notice carries it as
`details.reasonCode`; notices from before today have none.

## Tests

| Test                                                  | What it proves                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/e2e/staff-mfa-reset.e2e-spec.ts`                | Over HTTP: two people, two notices and two audit rows for a reset; never the asker; a fresh step-up to ask and to complete; staff accounts, one's own, accounts without it and a second request refused; the lapse; refusal                                                            |
| `test/integration/identity-administration.spec.ts`    | The database refuses a completion without two people, without a check, or late, and a second waiting request; two administrators completing at once; a grant racing a reset, in either order                                                                                           |
| `administration.policies.spec.ts`, `evaluate.spec.ts` | Every caller against every reset action; the asker and the person never complete it; the step-up                                                                                                                                                                                       |
| `test/e2e/moderation-takedowns.e2e-spec.ts`           | Over HTTP: hidden at once and then withdrawn; the organization told the category, the reason and the decision; reversed by another moderator; moderators and administrators alone; a second take-down refused (404 for a listing, 409 for a profile); refusals; an open report decided |
| `test/integration/moderation.spec.ts`                 | A flag's take-down is told under its worst reason; the database refuses a take-down without a category, or with an unknown one                                                                                                                                                         |
| `moderation.policies.spec.ts`, `moderation.spec.ts`   | Who may take content down; `worstReason`                                                                                                                                                                                                                                               |

## Mutation runs

Run on 2026-12-18. Each guard was removed alone, its tests run against a database rebuilt
from the migrations, and the file restored from git.

| Removed                                                                     | Result                                                                                                                               |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `isNotSelf(subject, reset.requestedBy)` from `mfa_reset.approve`            | Fails: "is never completed by whoever asked, nor by the person themselves" (1 of 7)                                                  |
| `notice: SecurityNotice.MfaReset` from the completion's `StaffActions` call | Fails: "takes two people, tells the account's own address twice, audits both, and then resets" (1 of 7)                              |
| `@RequireStepUp()` from the approvals route, alone                          | **Passes, 7 of 7.** `mfa_reset.approve` is also in `STEP_UP_ACTIONS`, which `evaluate()` checks in the use-case, and that refuses it |
| `@RequireStepUp()` and `mfa_reset.approve` from `STEP_UP_ACTIONS`, together | Fails: "needs a fresh re-authentication to ask and to complete" (1 of 7)                                                             |
| `mfa_reset.approve` from `STEP_UP_ACTIONS`, alone                           | Fails: `evaluate.spec.ts`, the test that pins the set (1 of 237)                                                                     |
| `mfa_reset_requests_two_people` from the migration                          | Fails: "is refused by the database without two people, an identity check, or in time" (1 of 18)                                      |

The step-up on completing a reset is held twice, on the route and in the use-case's
authorization. Removing either alone leaves the other refusing, and the unit test fails if
the set loses the action. The e2e test fails only when both go.

## Not built, and why

- **Warnings** (ADM-019's "warn") move to the support-cases pull request. ADM-022 asks that
  the subject be told the route to appeal, and the route for a warning is a support case,
  which that pull request builds.
- **Restricting a capability and terminating** (ADM-019) are not built. Suspensions still
  take a free-text reason and no code, and their email names no category and no appeal
  route (ADM-022): a suspension cannot be appealed.
- **ADM-020 and ADM-021**, what a suspension must preserve and the second decision before it
  cancels confirmed stays, have no build and no row.
- **An organization reinstated does not get its withdrawn listings back** (ADM-023): each
  is published again by its organization, through the gate.
