# Reconciling the traceability matrix with SRS-PMTP-001

Phase 7 close-out, 2026-12-14. Written for whoever next works from the matrix: the frontend
engineer, the product owner and the next build session.

Until this pass, 152 rows of [`../traceability-matrix.md`](../traceability-matrix.md) carried
requirement text reconstructed from the phase prompts (marked †), because the specification
was not in the repository. It now is: `docs/specs/SRS-PMTP-001.pdf`, with a markdown rendering
beside it. This document records what changed when each row was set against the real
statement, and why. It changes no application code, test, migration or invariant evidence.

## Method

**The PDF is the source.** Every requirement row was read from the PDF's own tables (all 142
pages, 828 rows) and compared with the markdown rendering. The markdown has defects, listed
below, so the matrix quotes the PDF wherever the two differ.

**Each row was judged against its real statement.**

- A row stays `verified` only if the tests it names prove every clause of the statement.
  Where a clause names something that does not exist and cannot be done without it, such as
  step-up before an operation that has not been built, the row says so in its own text.
- Where the evidence for a statement already existed under another row, because the
  reconstruction had put the right test against the wrong ID, it moved to its own row. Each
  such row is marked re-traced in the tables below. Its status is unchanged, but its evidence
  is new to it, so check these first.
- Where the evidence proves only part of a statement, the row is `in-progress`, and its
  Implementation cell names the missing part.
- Where nothing exists for the real statement, the row is `not-started`. The prompt for this
  pass sent every row whose evidence no longer matched to `in-progress`. The matrix defines
  that status as "partially implemented", and for these rows nothing is, so the matrix's own
  definition was followed. Each one is listed, so the choice can be reversed.
- No row was kept `verified` by reading its new text loosely. Where the statement is broader
  than the evidence, the row went down.

**Not only † rows were wrong.** Some rows without the mark carried another ID's text. They
were judged the same way, and the tables list them.

**Evidence that traces to no requirement.** Some reconstructed rows described features
that are built and tested but are not the subject of any SRS-PMTP-001 statement, such as
the case-insensitive unique email address. Those tests still run. The tables below say where
each one went; none of them is lost from the suite.

**Test names that cite a reconstructed ID.** Many tests carry the reconstructed ID in their
title, for example `idle timeout (ACC-024)`, where ACC-024 is really the CSRF requirement.
This pass changes no test, so those titles now point at the wrong statement. The tables say
which ID the evidence belongs to now. Renaming the titles is a separate, test-only change.

## Defects in the markdown rendering

`docs/specs/SRS-PMTP-001.md` was extracted from the PDF and is lossy. It is left as it is,
because this pass edits no requirement text. A fresh extraction, checked against the PDF
table by table, should replace it. Until then, read the PDF before relying on any statement
listed here.

| Defect                                                                                                                                                                                                                                                                  | Rows                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **RSK-13 is missing.** The PDF has it on page 137: "Media and evidence handling leaking private documents through a misconfigured bucket", likelihood Low, impact High, owner Security. The markdown's contents count of 27 for RSK is therefore wrong; the PDF has 28. | RSK-13                                                                                                                                                                                                                                               |
| A compound word's hyphen, falling at a PDF line break, is dropped: "known-breached" becomes "knownbreached"                                                                                                                                                             | ACC-013, ACC-017, ADS-021, BOOK-019, BOOK-026, DAT-003, DAT-006, LEG-014, LEG-025, MSG-004, MSG-007, MSG-011, PAY-018, PLT-015, PROP-010, PRT-011, PRT-026, SEA-017, SEA-033, TRK-003, TRK-018, TRK-026, TRK-039, TRU-004, TRU-005, TRU-010, TRU-011 |
| A gate marker is cut off at `[GATE-`                                                                                                                                                                                                                                    | ADM-017, ADS-019, ADS-028, ANL-024, DAT-010, LEG-014, PAY-003                                                                                                                                                                                        |
| A gate marker is missing altogether                                                                                                                                                                                                                                     | LEAD-021, LEG-001, LEG-006, LEG-018, NFR-039, PAY-005                                                                                                                                                                                                |
| The next section's heading and opening prose are run into the statement                                                                                                                                                                                                 | ANL-025, NFR-040, INV-A7, INV-C10, INV-D7, INV-E6                                                                                                                                                                                                    |
| Priority, origin and verification method are empty                                                                                                                                                                                                                      | ADM-018 (P1, `[STANDARD]`, A), ANL-025 (P0, `[DERIVED]`, D), NFR-040 (P0, `[STANDARD]`, T)                                                                                                                                                           |
| The verification method is empty                                                                                                                                                                                                                                        | LEG-001 to LEG-028, VER-001 to VER-006                                                                                                                                                                                                               |
| Columns are run together in the tables that are not requirements                                                                                                                                                                                                        | ACP, ASM, CON, DEC, DEP, OPN and RSK (114 rows)                                                                                                                                                                                                      |

In all, 45 statements in the requirement families read differently in the two files. In
every case, the matrix quotes the PDF.

Every ID that appears in either file appears in both, except RSK-13. No ID in the
traceability matrix's requirement families is missing from the PDF, other than the ones
the matrix invented, which are listed under the family counts below.

## Family by family

Each table lists every row whose status, evidence or text changed in substance.
"Was" is the row's old text. The new text is the statement in the matrix.

### ACC: accounts, authentication, sessions, MFA, consent

38 rows; 17 were marked †. Status changed on 10: 10 down, 0 up.

| From       | To            | Rows |
| ---------- | ------------- | ---- |
| `verified` | `in-progress` | 6    |
| `verified` | `not-started` | 4    |

| ID      | Was                                                                                      | Status                     | Why                                                                                                                                                                                                                                                                                                               |
| ------- | ---------------------------------------------------------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ACC-001 | † Self-service registration by email address                                             | `verified`                 | The reconstruction's registration evidence belongs to ACC-002 and moves there. The real statement is proven by the phase 4 anonymous search test and the phase 3 anonymous public read, both of which send no session.                                                                                            |
| ACC-002 | One account per person; roles and memberships attach to it                               | `verified`                 | Not marked † but not the specification's statement either. Its authorization evidence moves to ACC-008. Registration requires an email address (the statement's "or a phone number" is satisfied by requiring the email address), a credential, and acceptance of the versions in force.                          |
| ACC-003 | † An address belongs to one account, compared case-insensitively                         | `verified`                 | The reconstruction (case-insensitive unique address, `users_email_normalized_uniq`) has no requirement of its own and leaves the matrix; its tests still run. The real statement is proven by the registration and consent tests.                                                                                 |
| ACC-004 | The accepted terms and privacy versions are recorded, and must be the versions in force  | `verified`                 | Not marked † but its text was ACC-003's. The evidence that proves the real statement was split between this row and the reconstructed ACC-005.                                                                                                                                                                    |
| ACC-005 | † An account is usable only after its address is verified                                | `verified` → `not-started` | The reconstruction was about email verification (now ACC-004). Phone verification by one-time code does not exist. Nothing yet uses a phone number for sign-in or notifications, so nothing violates the statement, but nothing proves it either.                                                                 |
| ACC-007 | † Registration does not reveal whether an address is registered                          | `verified`                 | The reconstruction matched the statement for email addresses. Registration accepts no phone number, so the phone half has no surface.                                                                                                                                                                             |
| ACC-008 | Profile: display name, phone, locale, time zone                                          | `verified`                 | Not marked † but not the statement. The profile evidence (`PATCH /me`) has no requirement of its own. The evidence for several roles across several organizations came from the old ACC-002 row.                                                                                                                  |
| ACC-009 | † Account lifecycle: pending, active, suspended, closed; only an active account signs in | `verified` → `in-progress` | The reconstruction (account lifecycle) has no requirement of its own; its evidence supports ACC-004 and ACC-021. Invitations exist, but not invitation-driven registration with a pre-bound membership.                                                                                                           |
| ACC-011 | Password policy, including a breached-credential check                                   | `verified`                 | Not marked † but its text was ACC-013's. The hashing evidence came from the reconstructed ACC-013 row.                                                                                                                                                                                                            |
| ACC-013 | † Credentials never stored or logged in plain text; Argon2id with a scrypt fallback      | `verified`                 | The reconstruction was ACC-011's subject and its evidence moves there. The password-policy evidence came from the old ACC-011 row.                                                                                                                                                                                |
| ACC-017 | † A credential change ends the person's other sessions                                   | `verified` → `in-progress` | The reconstruction is ACC-023's subject and its evidence moves there. Of the detections the statement names, none exists.                                                                                                                                                                                         |
| ACC-018 | † Short-lived access tokens, checked against the session on every request                | `verified` → `in-progress` | Finding for the product owner. The implementation is deliberately stronger: a revoked role takes effect on the next request rather than at token expiry. But it does not carry the role assignments and token version the statement requires. Either the specification changes (CHG-001) or the claims are added. |
| ACC-021 | † A person can list their live sessions                                                  | `verified`                 | The reconstruction's listing evidence moves to ACC-022. Individual and bulk server-side revocation, bounded by the next request, is proven by the old ACC-022 and ACC-038 rows' tests.                                                                                                                            |
| ACC-022 | † A person can end any of their sessions, effective within the access token lifetime     | `verified` → `in-progress` | The reconstruction was ACC-021's subject. The list exists but lacks the approximate location the statement requires.                                                                                                                                                                                              |
| ACC-023 | † Signing out ends the current session                                                   | `verified`                 | The reconstruction (sign-out) has no requirement of its own; its evidence is part of ACC-021's individual revocation. The real statement's evidence came from the old ACC-017 row and the MFA and closure suites.                                                                                                 |
| ACC-024 | † Sessions have an absolute lifetime and an idle timeout                                 | `verified` → `not-started` | The reconstruction (absolute and idle session lifetime, `session-lifetime.ts`) has no requirement of its own; its tests still run. The statement is conditional on cookie authentication, which no surface uses. No test asserts that, so the row cannot be verified.                                             |
| ACC-026 | † TOTP enrolment, confirmed by a code before it takes effect                             | `verified` → `in-progress` | The reconstruction proves the first half (available to all users). The onboarding offer to agency administrators is not built.                                                                                                                                                                                    |
| ACC-029 | Step-up before sensitive operations                                                      | `verified`                 | Kept: every listed operation that exists requires step-up. Export (ACC-035) must require it when built.                                                                                                                                                                                                           |
| ACC-030 | † Sign-in asks for the second factor when one is enrolled                                | `verified` → `not-started` | The reconstruction (the sign-in challenge) has no requirement of its own; its tests support ACC-025 and ACC-027. A staff MFA reset does not exist.                                                                                                                                                                |
| ACC-031 | † Password reset by a single-use emailed link, answered identically for every address    | `verified`                 | The reconstruction matches the statement. The tests cover identical answers, single use, expiry and the completion email.                                                                                                                                                                                         |
| ACC-035 | † A person can see their consent state and history                                       | `verified` → `not-started` | The reconstruction (consent state and history, `GET /me/consents`) supports ACC-032 and ACC-034 and has no requirement of its own. Data export does not exist.                                                                                                                                                    |
| ACC-038 | † Suspension by staff blocks sign-in and ends the person's sessions                      | `verified` → `in-progress` | The reconstruction (suspension) belongs to ACC-021 (bulk revocation) and staff administration. Log redaction is proven, but not the other three surfaces the statement names.                                                                                                                                     |

Unchanged, their old text a faithful summary of the statement and their evidence proving it: ACC-006, ACC-010, ACC-012, ACC-014, ACC-015, ACC-016, ACC-019, ACC-020, ACC-025, ACC-027, ACC-028, ACC-032, ACC-033, ACC-034, ACC-036, ACC-037.
