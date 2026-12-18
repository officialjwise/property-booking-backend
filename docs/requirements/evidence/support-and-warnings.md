# Evidence: support cases and warnings

ADM-019 (warn), ADM-022, ADM-023 and ADM-024, built on 2026-12-18 as the fourth of six pull
requests for the super-administrator controls. The one before it is
[`staff-enforcement.md`](staff-enforcement.md): resets of two-step verification and direct
take-downs.

## What the product owner asked, and how the work was split

The request asked for the super administrator's controls in one slice, and allowed the pull
request to be split. It is split in six:

1. ACC-024, the origin check on the cookie routes (#81).
2. Lists, filters, counts and `GET /admin/users/{id}`.
3. Resets of two-step verification, and direct take-downs.
4. **This one: support cases and warnings.** Warnings were planned for the third part, and
   moved here because ADM-022 asks that the person warned be told the route to appeal, and
   the route is a support case.
5. Viewing the site as a user (ADM-025 to ADM-027). It needs a support case and the
   requester's consent recorded on it, so it follows this one.
6. Settings and feature switches (ADM-028 to ADM-032).

## Warnings (ADM-019, ADM-022, ADM-023)

`POST /admin/users/{userId}/warnings` records a warning with a `reasonCode`, a value of
`ReportReason`, the same vocabulary a report and a take-down use. Nothing on the account is
restricted: a warning is the lightest of ADM-019's actions, a record the next decision
about the account can read.

- **Who.** Whoever may restrict the account: an administrator or support agent, never for
  themselves, and for a staff account an administrator only. The same rule as a
  suspension (`mayRestrict`).
- **What the person is told** (ADM-022). In the app, a `security` notification whose
  details carry `notice: account_warned`, `warningId` and `reasonCode`. By email, the
  category in words and the route to appeal: a support case about the warning. The reason
  staff wrote is written to the person, who reads it at `GET /me/warnings`, where no
  member of staff is named.
- **Withdrawal** (ADM-023). `POST /admin/warnings/{warningId}/withdrawals` marks it
  withdrawn, with who, when and why, and tells the person. The row is never deleted, and
  the database refuses a withdrawal half-recorded or by the person warned
  (`account_warnings_withdrawn`, `account_warnings_not_own`). Anyone who may restrict the
  account withdraws it, the one who gave it included, so a mistake is undone by whoever
  made it.
- **Appeal** (ADM-022). The person opens a support case with `category: appeal` and the
  warning as its subject. Only an appeal names a warning, and an appeal names nothing else
  (`support_cases_appeal_names_warning`). A warning has one open appeal at a time
  (`support_cases_one_open_appeal`); once resolved, another may be opened. The use-case
  looks first, but two appeals opened at once both pass its look: the database refuses the
  second, and the use-case answers it with the same `409` as the look. An appeal upheld is
  a withdrawal; refused, the case is resolved and the warning stands.

## Support cases (ADM-024)

A case carries each thing ADM-024 names:

| ADM-024 asks for           | Where it is                                                                                           |
| -------------------------- | ----------------------------------------------------------------------------------------------------- |
| a subject                  | `subject_type` and `subject_id`: the requester's account, an organization, a reservation or a warning |
| a requester                | `requester_id`, the person who opened it                                                              |
| a category                 | `category`: account, booking, listing, billing, safety, appeal or other                               |
| a state                    | `state`: open, waiting on the requester, or resolved, with `resolved_at` while resolved               |
| an assignee                | `assignee_id`, an active administrator or support agent, never the requester                          |
| a full interaction history | `support_case_entries`: every message, note, change of state and assignment, never edited or removed  |

- **A subject is the requester's own, or it is absent.** Their account; an organization
  they belong to; a reservation they made, or that their organization listed or hosts; a
  warning they were given. Anything else answers 404, so a case cannot be used to learn
  whether someone else's reservation or warning exists.
- **The history is append-only** (`support_case_entries_append_only`, the trigger every
  append-only table here uses). A note is staff's alone
  (`support_case_entries_notes_are_staff`).
- **The history is in the order it was written,** by time and then by id. One change of
  both state and assignee writes two events at the same instant, and those two follow
  their ids. Paging is still exact, because the order is total.
- **What the requester sees.** Messages and changes of state. Never a note, an assignment,
  or which member of staff wrote anything: staff entries read as from the support team.
  The presenters decide this from whether the reader may write a note on the case, so a
  member of staff with a case of their own sees it as its requester.
- **Who works a case.** Administrators and support agents read every case, list the queue
  (oldest first, `unassigned=true` for the cases nobody has), assign, move and annotate,
  but not their own case. Each change by staff is an event in the history and a row in
  the audit trail (`support_case.updated`).
- **Reopening.** The requester's message on a case waiting for them, or resolved, opens it
  again, and the message carries `details.state: open` so the history says so.

## Decisions taken, for the product owner to confirm

- **The person reads the reason staff wrote.** ADM-022 asks for the category; the reason
  is shown too, because a warning nobody can understand cannot be appealed. Staff are told
  so in the API's description of the field.
- **Nobody is told when staff answer a case.** A notification needs a new
  `NotificationKind`, a new value in a field the deployed frontend reads, and its contract
  checker may refuse a value it does not know. It is left until the frontend is ready for
  it; until then the frontend shows a case's history when it is opened.
- **A case's words are not erased when the requester closes their account,** as a
  conversation's are not. Erasing what a closed account wrote is the retention purge
  DAT-002 still owes, for both.

## Tests

| Test                                     | What it proves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/e2e/support-cases.e2e-spec.ts`     | Over HTTP: a warning with its code, restricting nothing, told in the app and by email with the category and the appeal route, and audited; refused without a code and to anyone who may not restrict the account; withdrawn in the record, once, and told; an appeal of one's own warning, once at a time; a case's every field and whole history in order, as staff and as the requester see it; absent to anyone else; only support staff annotate, move or assign, never their own case; subjects of one's own alone, a reservation included |
| `test/integration/support-cases.spec.ts` | The database refuses a warning of oneself, an unknown code, and a withdrawal half-recorded or by the person warned; two withdrawals at once make one; two appeals at once make one; it refuses a second open appeal, an appeal of anything but a warning, a requester assigned their own case, a resolved case without its time; it keeps every entry as written and refuses a requester's note                                                                                                                                                 |
| `support.policies.spec.ts`               | Every caller against every case action; a member of staff on their own case; a case hidden rather than refused                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `administration.policies.spec.ts`        | Every caller against every warning action; staff accounts to administrators alone; nobody's own                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `email-templates.spec.ts`                | Every notice, the warning's included, renders                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

## Mutation runs

Run on 2026-12-18. Each guard was removed alone, its tests run against a database rebuilt
from the migrations, and the file restored from git.

| Removed                                                                                  | Result                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `support_cases_one_open_appeal` made an ordinary index, not unique                       | Fails: "opens one appeal of a warning when two are opened at once" and "refuses a second open appeal, an appeal of anything but a warning, and a requester assigned their own case" (2 of 5) |
| The filter that shows the requester only messages and changes of state                   | Fails: "carries a subject, a requester, a category, a state, an assignee and the whole history" (1 of 9)                                                                                     |
| `isNotSelf(subject, supportCase.requesterId)` from the rule for working a case, unit run | Fails: "treats a member of staff with a case of their own as its requester" (1 of 33)                                                                                                        |
| The same, end to end                                                                     | Fails: "treats a member of staff with a case of their own as its requester" (1 of 9)                                                                                                         |
| `support_case_entries_append_only`                                                       | Fails: "keeps every entry of a case as it was written, and lets only staff write a note" (1 of 5)                                                                                            |

## Not built, and why

- **Restricting a capability and terminating** (ADM-019), as `staff-enforcement.md` says.
- **Telling the requester of a reply**, above.
- **Viewing the site as a user** (ADM-025 to ADM-027) is the next pull request.
