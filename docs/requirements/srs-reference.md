# SRS-PMTP-001: how to use the requirement baseline

The specification is the contract between what was agreed and what gets built. This page
is the index: what the ID families mean, how to cite them, and what the markers do.

**The specification is committed at `docs/specs/SRS-PMTP-001.pdf`**, with a greppable
rendering beside it at `docs/specs/SRS-PMTP-001.md`. The PDF is authoritative: if the two
disagree, the PDF wins. Read a requirement's statement from the markdown, and never edit a
statement there to match the code. A requirement changes by a new version of the
specification, not by an edit in this repository.

The baseline is version 1.2: the PDF plus `docs/specs/SRS-PMTP-001-CR-001.md`, which
records ADR-0010's replacement of guest payment with listing fees, plus
`docs/specs/SRS-PMTP-001-CR-002.md`, which withdraws SMS. A FEE identifier, and BOOK-043
to BOOK-046, INV-B11, INV-B12 and INV-D8, come from CR-001 and not from the PDF. MSG-029
comes from CR-002.

## Citing a requirement

An ID looks like `BOOK-017`, `TRK-021`, `NFR-034` or `INV-A3`. Cite them in four places:

| Where        | How                                                                |
| ------------ | ------------------------------------------------------------------ |
| Commit body  | `Satisfies: BOOK-008, BOOK-010` and `Evidence: INV-A1`             |
| Pull request | The template's Requirements and Invariants fields                  |
| Code comment | On the constraint or rule the requirement produced, not everywhere |
| Test name    | In the describe block for an invariant evidence test               |

Cite the requirement where it explains a decision a future reader would otherwise
question. A comment reading `// BOOK-017` above an obvious line is noise; one explaining
why a hold must not be revivable earns its place.

## Families

| Family | Covers                                                      | Phase |
| ------ | ----------------------------------------------------------- | ----- |
| ACC    | Accounts, authentication, sessions, MFA, consent            | 1     |
| ORG    | Organizations, memberships, mandates, commercial terms      | 2     |
| TRU    | Verification, evidence handling, licensing, moderation      | 2     |
| PROP   | Properties, units, listings, media, the publish gate        | 3     |
| SEA    | Search, filters, map, ranking, saved searches               | 4     |
| LEAD   | Enquiries, lead routing, offers, contact disclosure         | 5     |
| TRK    | Viewings, dispatch, consented tracking, retention           | 5     |
| RATE   | Rate plans, pricing, availability, inventory, restrictions  | 6     |
| BOOK   | Quotes, holds, bookings, amendments, cancellation           | 6     |
| PAY    | Payment intents, webhooks, ledger, refunds, payouts         | 7     |
| MSG    | Conversations, notifications, reviews                       | 7     |
| ADS    | Storefronts, advertising, subscriptions                     | 8     |
| PRT    | Partners, scoped feeds, referrals, channel synchronization  | 8     |
| ADM    | Back office, risk, enforcement, support, configuration      | 2, 8  |
| ANL    | Event taxonomy, metric definitions, dashboards              | 8     |
| PLT    | Audit, outbox, idempotency, money, time, API conventions    | 0     |
| NFR    | Performance, availability, security, privacy, observability | All   |
| INV    | The five correctness invariants and their evidence          | All   |
| LEG    | Legal and regulatory requirements and their gates           | All   |
| DAT    | Data classification, retention, subject rights              | All   |

## Priorities

| Priority | Meaning                                                           |
| -------- | ----------------------------------------------------------------- |
| P0       | Launch-critical. The product cannot open to the public without it |
| P1       | First increment after MVP. Planned, not launch-blocking           |
| P2       | Later or conditional, often blocked on a contract or licence      |

## Gate markers

A requirement carrying a gate marker must not be enabled even when the code is finished.
The gate is enforced by a feature flag that is off by default, and the flag is not turned
on in a production environment until the gate's evidence is recorded.

| Marker           | Blocked until                                                 | Flag                                           |
| ---------------- | ------------------------------------------------------------- | ---------------------------------------------- |
| `[GATE-LEGAL]`   | Written sign-off from counsel in the operating jurisdiction   | varies                                         |
| `[GATE-PSP]`     | Executed merchant agreement and passing sandbox certification | `FEATURE_PAYMENTS`                             |
| `[GATE-PARTNER]` | Signed partner agreement and passing end-to-end adapter tests | `FEATURE_PARTNER_FEED`, `FEATURE_CHANNEL_SYNC` |
| `[GATE-DPIA]`    | Completed data protection impact assessment                   | `FEATURE_LIVE_TRACKING`                        |

Building the code behind a gate is encouraged. Enabling it is not an engineering
decision.

## Origin tags

The specification tags each requirement with where it came from, and the distinction
matters when something looks wrong:

| Tag          | Meaning                                                            |
| ------------ | ------------------------------------------------------------------ |
| `[PROMPT]`   | Stated or directly implied by the original product brief           |
| `[DERIVED]`  | Inferred from product intent. **Needs product owner confirmation** |
| `[STANDARD]` | Imposed by a standard, a regulation or accepted practice           |

A `[DERIVED]` requirement that turns out to be wrong is a specification change, not a
defect. Raise it rather than building around it.

## The five invariants

`INV-A` through `INV-E` are not ordinary requirements. They are properties that must hold
at all times, each with numbered evidence items that must pass before a feature touching
them is called complete. See [`../architecture/invariants.md`](../architecture/invariants.md).

## Open decisions

Specification section 30 holds the decision register: every open item with a recommended
decision, its reasoning and its owner. Three items remain genuinely open and are listed
there with what would settle each.

If implementation forces a decision that the register does not cover, record it as an ADR
rather than deciding silently in a pull request.

## When the specification and reality disagree

The specification was written before the code. Where implementation shows a requirement
is wrong, impossible or more expensive than it is worth:

1. Do not quietly build something different. The traceability matrix becomes fiction.
2. Record the conflict in the pull request, naming the ID.
3. Raise it with the product owner, with a recommended alternative rather than a question.
4. Once settled, update the specification and the matrix in the same change as the code.
