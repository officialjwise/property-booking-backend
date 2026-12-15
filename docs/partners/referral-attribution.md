# Referral attribution

How the platform credits a partner with a conversion: the link, the arrival,
the claim, the model and the exclusions. It is the document PRT-018 and PRT-022
ask for, and what a partner is shown when it asks how its report was counted.
The rules are DEC-21's: last touch within a 30-day window, signed links and
documented exclusions.

Referral tracking is behind `[GATE-DPIA]` (PRT-020). `FEATURE_REFERRAL_TRACKING`
is on in development and tests and refused in production at boot, with a
placeholder signing secret refused too, until the assessment, the lawful basis
and the cookie and privacy notice are in place. Nothing here relies on a
cookie or on following a person across sites: the frontend keeps the token
it is given, and sends it back once.

## The link (PRT-015, PRT-016)

A platform administrator issues a link to a partner whose contract is in
force and whose referral terms are recorded. It names:

| Parameter | Meaning                                                                                                                        |
| --------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `ref`     | The partner's id.                                                                                                              |
| `rt`      | The target's kind: `listing`, `search` or `storefront`.                                                                        |
| `rtk`     | The target: a listing's id, a storefront organization's id, or a search's URL-encoded query string.                            |
| `cmp`     | Optional. A campaign name: lower-case letters, digits, `-` and `_`, at most 40.                                                |
| `sig`     | HMAC-SHA256 over `pmtp-referral-v1`, then each value above on its own line, with `REFERRAL_SIGNING_SECRET`, in lower-case hex. |

Changing any value, adding a campaign or dropping one breaks the signature.
The API answers an arrival with a broken signature `422 REFERRAL_LINK_INVALID`,
rule `signature`, and records nothing. A correct signature whose partner is
suspended, or whose contract is not in force at the arrival, gets the same
code with the rule `partner`, and records nothing either.

## The arrival (PRT-017)

The frontend sends the link's values to `POST /api/v1/referral-arrivals` when
a visitor lands. Each arrival is recorded with:

- the partner;
- the target and its kind;
- the campaign;
- the instant it arrived;
- the window that applied;
- the instant the window closes;
- the exclusion, if any.

A signed-in visitor's arrival is bound to them at once. A signed-out
visitor's arrival answers with an attribution token, which is shown once and
stored only as its hash. The frontend keeps the token and sends it to
`POST /api/v1/referral-arrivals/claims` when the visitor signs in. A token
claims its arrival once, and only while the window is open.

The window is `REFERRAL_ATTRIBUTION_DAYS`: 30 days by default, at most 90. A
changed setting applies to arrivals after the change. Each arrival keeps the
window it was recorded with.

## Exclusions (PRT-022)

An arrival is recorded either way. When an exclusion applies, it is counted
for nobody and carries no token. The rules are checked in this order, and
the first that applies is recorded:

1. **Known bot traffic (`bot`).** The user agent is missing, or it matches
   one of the patterns in `BOT_USER_AGENTS` in
   `apps/api/src/modules/partners/domain/referral-rules.ts`. Those patterns
   cover crawlers, spiders, link previewers, uptime monitors, headless
   browsers and scripted HTTP clients such as curl, wget, python-requests,
   Go, Java, node-fetch, axios and Postman. A real visitor the list
   misjudges is not credited, which is the safe side.
2. **Internal traffic (`internal`).** The visitor holds a platform role, or a
   support agent is acting as them.
3. **Self-referral (`self_referral`).** The visitor belongs to the
   organization that owns the link's listing or storefront.

The same rules are applied again when a conversion happens. A conversion by
someone who holds a platform role, or who belongs to the organization whose
listing converted, is credited to nobody, whatever the arrival said.

## The model (PRT-018, PRT-019, INV-E6)

**Last touch.** When a person converts, the platform considers their
arrivals that meet all of these:

- counted;
- claimed by the time of the conversion;
- arrived before the conversion;
- still inside their window when it happened.

Only the latest of those is the last touch. If two arrived at the same
instant, the one with the greater id wins, so the answer never depends on
the order the rows are read in.

The last touch's partner is credited only when all of these hold at the
conversion:

- the partner is active, with its contract in force;
- its referral terms then in force count this kind of conversion: an
  enquiry, a confirmed viewing (`viewing.confirmed`) or a confirmed booking
  (`booking.accepted`).

Otherwise nobody is credited. An earlier partner never inherits a
conversion the last touch could not have.

**One credit at most.** A conversion is credited once, to one partner. The
database holds this with a unique constraint on the conversion
(`referral_attributions_once`), not the application. The credit records the
version of the partner's terms it was counted under. A credit is never
changed or deleted.

## The report (PRT-021, ANL-016)

`GET /api/v1/partner/referral-report`, with the partner's key, gives the
calling partner these counts over a period:

- its counted arrivals;
- its excluded arrivals, by rule;
- its credited conversions, by kind.

The figures are its own and nobody else's. Every read is logged.
`earnedCommission` is `null`, because no referral commission is modelled
and none is computed from the ledger. That is why PRT-021 is
`in-progress`.
