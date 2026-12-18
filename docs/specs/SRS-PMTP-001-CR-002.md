# CR-002: SMS is withdrawn; email is the channel

Change request against `SRS-PMTP-001` version 1.1 of 2026-12-14, which is the PDF plus
CR-001.

|                                 |                                                                                |
| ------------------------------- | ------------------------------------------------------------------------------ |
| **Requester**                   | Daniel Amoako Kodua, product owner                                             |
| **Raised**                      | 2026-12-16                                                                     |
| **Decision record**             | None. The product owner's decision of 2026-12-16, recorded here, is the record |
| **Approval**                    | Product owner. No gate owner's approval is carried; see _Gates_ below          |
| **Baseline after this request** | SRS-PMTP-001 version **1.2**                                                   |

> **How to read the baseline.** The PDF at `docs/specs/SRS-PMTP-001.pdf` remains version
> 1.0 and is authoritative for every statement it contains. CR-001 amends it to 1.1, and
> this request amends that. For the IDs this request names it is current, for the IDs
> CR-001 names and this request does not, CR-001 is, and for every other ID the PDF is.
> Version 1.2 means _PDF 1.0 plus CR-001 plus CR-002_.

## The change

**SMS is cancelled entirely.** The platform sends no text message, of any kind, to
anyone: no one-time code, no reminder, no alert, no marketing. No SMS provider is to be
contracted, and none will be.

**Email is the channel for everything that SMS would have carried.** Email is sent
through a provider adapter, behind the existing mail port; the provider the product
owner has chosen is Resend. Naming the provider is not a requirement. Which provider
stands behind the port is a deployment choice, and changing it needs no change
request.

The reason is the product owner's: one outbound channel the platform controls end to
end, at a single provider, rather than a second provider with sender registration per
market for a channel nothing in the product needs. Email already carries every
security and reservation notice that is sent today.

## Impact: requirements withdrawn (2)

Per CHG-004 each keeps its identifier and its reason, so that historical commits and
test records stay meaningful. The reason for both is the same: the statement cannot be
met without SMS, and SMS is withdrawn.

| ID      | Requirement                                                                                                      | Reason                                                                                                                                                                                                                                                             |
| ------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| MSG-012 | Notification channels shall include in-app, email, SMS and push, each behind a provider adapter                  | SMS is not a channel. The withdrawal is of the whole row, at the product owner's instruction, so that no later reading treats SMS as owed. Its other three channels are not withdrawn: they are restated without SMS as MSG-029, below                             |
| ACC-005 | A phone number shall be verified by a one-time code before it can be used for login or for viewing notifications | A one-time code reaches a phone by SMS. With no SMS a phone number cannot be verified, so it is never used to sign in or to receive a notification. A phone number stays an optional, unverified profile field, which is what was built; ACC-005 was never started |

## Impact: requirements added (1)

| ID      | Requirement                                                                                                               |
| ------- | ------------------------------------------------------------------------------------------------------------------------- |
| MSG-029 | Notification channels shall include in-app, email and push, each behind a provider adapter. SMS is not a channel (CR-002) |

MSG-029 is MSG-012 with SMS removed, and nothing else changed. It takes the next free
identifier, because MSG-021 to MSG-028 are reviews. It keeps push, because withdrawing
push is not part of this decision; see _Open for the product owner_ below.

## Impact: requirements amended, not withdrawn (5)

Each of these named SMS, or a phone that only SMS could verify, among alternatives. The
alternative that rests on SMS falls; the rest of the statement stands unchanged. None
changes status: in every case the clause that falls was the one not built, and the
evidence already proves the clause that remains.

| ID       | Statement                                                                                                                                                                                                        | What changes                                                                                                                                                                                                                          |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ACC-002  | Registration shall require an email address or a phone number, a credential, and acceptance of the current terms and privacy policy version                                                                      | Registration requires an email address. "Or a phone number" is withdrawn: an account registered by phone alone could never be verified (ACC-004 and ACC-005) or reached. Registration by email is what was built and proven           |
| ACC-007  | Registration shall not reveal whether an email address or phone number already exists on the platform                                                                                                            | "Or phone number" falls with ACC-002's phone branch: registration takes no phone number, so there is no phone answer to give away. The email clause stands as proven                                                                  |
| LEAD-002 | An enquiry shall require a verified email or phone before it is delivered to the organization, to suppress anonymous abuse of supply-side contact details                                                        | An enquiry requires a verified email. "Or phone" is withdrawn with ACC-005, since no phone can be verified. Email was already the only route                                                                                          |
| NFR-019  | Loss of the maps provider, the email or SMS provider, the search index or the object store shall degrade gracefully with a stated user-visible behaviour, and shall not take down browsing or booking management | "The email or SMS provider" becomes "the email provider". The rest stands, and the row stays `in-progress` for the reasons it already gives                                                                                           |
| DEP-06   | Transactional email and SMS provider with sender registration (section 6, dependencies)                                                                                                                          | A transactional email provider with sender authentication. DEP-06 is a dependency, not a requirement row in the matrix, and is amended here so that section 6 stops promising an SMS provider. CHG-007 re-tests it at the next review |

The specification's table of provider interfaces (section 26.4) also has a row "SMS
and push: one-time codes, viewing and booking alerts". Its SMS half is withdrawn. It carries
no identifier, so it is recorded here and not in the matrix.

## Rows checked and unaffected

Every statement that names a channel, a phone or a one-time code was read against this
change. These stand as written:

| ID                        | Why it is unaffected                                                                                                                                      |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MSG-013                   | "At least one channel": email is one, and every transactional notification sent today goes by email or in-app                                             |
| MSG-014                   | Marketing consent per channel stands. One consequence is in _Work this creates_: the consent purpose `marketing_sms` still exists                         |
| MSG-015, MSG-016, MSG-019 | Dispatch, the outbox and delivery failures concern every channel alike                                                                                    |
| MSG-017                   | Channel preferences remain meaningful across in-app, email and push. See _Open for the product owner_ if push is also withdrawn                           |
| MSG-018                   | "A one-time code beyond its intended single purpose" applies to email tokens and authenticator codes as much as to SMS                                    |
| MSG-020                   | Each notification type names its channel; after this request the channel is email or in-app                                                               |
| SEA-031, TRK-006          | "The channels the user has consented to" and "consented channels" are any channels; neither names SMS                                                     |
| ACC-006, ACC-038          | One-time codes still exist without SMS: the emailed verification and reset tokens, and recovery codes. Both rules apply to them unchanged                 |
| LEAD-001                  | A preferred contact method is the enquirer's preference for how the organization replies, which may be a telephone call. The platform sends nothing by it |
| TRK-029, ACP-06           | "Any channel" and "every channel" are the realtime and API channels that could carry a location. SMS was never one                                        |
| PAY-005                   | Mobile money is a payment method, not a messaging channel                                                                                                 |

## Impact on tests

No test changes because of this request.

- No test proves SMS: nothing was ever sent by it. `SMS_DRIVER` is a setting that no
  code path reads to send anything.
- `listing-fee-notices.spec.ts` cites "MSG-012 to MSG-020" in its title. Per CHG-004 the
  identifier stays meaningful, and the test proves in-app fee notices, which MSG-029
  carries forward. Its title is not edited.
- The tests behind ACC-002, ACC-007 and LEAD-002 prove registration and enquiries by
  verified email. That is the whole of each statement as amended, so their `verified`
  status stands on the same tests, now proving a statement that asks no more than they
  show.
- MSG-029 cites the evidence MSG-012 cited for its in-app and email clauses, and is
  `in-progress` for the same reasons: email has no provider adapter merged, and there is
  no push.

## Impact on the phase plan

All eight phases are closed. No phase built or planned SMS, and none moves.

The email provider adapter is the work that makes MSG-029's email clause real. It is
not a phase: it is being built for the staging deployment, alongside the Resend account
the product owner holds. When it merges, MSG-029's row is updated with its evidence.

## Gates

CHG-002 requires the product owner's approval for a change to a P0 requirement, and
MSG-012, ACC-005, ACC-002, ACC-007, LEAD-002 and NFR-019 are P0. The product owner is the
requester. A gate owner's approval is required where a change touches money, location,
verification or legal gates. This one touches none:

- no money moves by any channel;
- no location is carried by any notification (MSG-018, INV-C10);
- ACC-005 is a phone number's verification on an account, not the verification gate over
  organizations, licences and evidence (TRU), and withdrawing it removes a way to sign
  in rather than adding one;
- `[GATE-LEGAL]` governs the content of notices, and no notice's content changes here.

The change narrows the platform's exposure: one provider fewer, holding personal data,
and no phone number used to authenticate anyone.

## Open for the product owner

**Is push withdrawn too?** "Email is the channel for everything" can be read as
withdrawing push as well. This request does not read it so, because the decision
recorded is about SMS, and push needs no SMS provider. MSG-029 therefore keeps push. If
push is withdrawn too, a further change request removes it from MSG-029, and MSG-017's
preferences then choose between in-app and email only.

**Answered on 2026-12-18: push is not withdrawn.** The product owner: SMS was removed
because it costs money per message and needs a provider, and push is neither. Push is
not built because no mobile app exists to receive it. That is "not built", not
"withdrawn". MSG-029 keeps push, MSG-017's preferences keep it, and no further change
request follows. The question is closed; do not reopen it.

### Work this creates

Neither item is done by this request.

| Work                                                                                                                                                                                                                                                                                                                  | Why                                                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stop offering marketing by SMS. `marketing_sms` is a consent purpose in the contracts package (`ConsentPurpose.MarketingSms`), on registration (`auth.dto.ts`), in `GET /me/consents` and in `POST /me/consent-records`. Existing consent records stay as they are: a consent history is evidence and is never edited | A person can today consent to marketing on a channel that will never exist. Removing it from the API is a contract change, announced to the frontend engineer with a version |
| Remove the `SMS_DRIVER` setting                                                                                                                                                                                                                                                                                       | Nothing reads it to send anything; it only suggests a channel that does not exist                                                                                            |

**Since this request** (recorded beside it, not changing it):

- `SMS_DRIVER` is gone from the configuration schema and `.env.example`.
- Marketing by SMS is retired (2026-12-18, the product owner): `ConsentPurpose` no longer
  has it; registration's `marketingSmsConsent` and `GET /me/consents`' `marketingSms` are
  removed; `POST /me/consent-records` refuses it. Migration `1797590000000-RetireSmsConsent`
  adds `consent_records_sms_retired`, which refuses a new grant and leaves every earlier
  record as it was: `GET /me/consent-records` still shows one, as
  `RetiredConsentPurpose.MarketingSms`, and closing the account still withdraws a grant
  left standing. A contract change, in the `v0.9.0` release note.
- The `phone` field stays. It is a contact detail, not an SMS channel, and the leads
  module's contact detection is built around phone numbers. Removing it would delete a
  live field because a different feature was cancelled.

## Revision history

| Version | Date       | Change                                                                                                                                            |
| ------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.0     | 2026-11-16 | Initial specification                                                                                                                             |
| 1.1     | 2026-12-14 | CR-001: free reservations; revenue from listing fees. 29 requirements added, 34 withdrawn, ORG-027 and ADS-020 to ADS-024 amended                 |
| 1.2     | 2026-12-16 | CR-002: SMS withdrawn; email is the channel. MSG-012 and ACC-005 withdrawn, MSG-029 added, ACC-002, ACC-007, LEAD-002, NFR-019 and DEP-06 amended |
