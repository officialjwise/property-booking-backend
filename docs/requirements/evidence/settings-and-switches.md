# Evidence: settings and feature switches

ADM-028 to ADM-032, built on 2026-12-18 as the sixth of six pull requests for the
super-administrator controls. The others are [`staff-enforcement.md`](staff-enforcement.md),
[`support-and-warnings.md`](support-and-warnings.md) and [`impersonation.md`](impersonation.md).

The product owner called this part ordinary work, with one condition: **a feature switch
read at runtime must never be able to turn on anything production refuses at boot.** That
condition is met by construction and proven below. None of the five rows is `verified`;
each says what it still lacks.

## What was built

One table, `setting_changes` (migration `1797640000000-PlatformSettings`). A setting's
value is its latest applied change, or the environment's while it has none. Nothing is
cached: `PlatformSettings` reads one indexed row at each use, so a change is in force on
every node from the next request after it commits, the same rule entitlements follow
(ADS-021).

| Key                                  | From the environment                | Read by                                                           | Category         | Range                 |
| ------------------------------------ | ----------------------------------- | ----------------------------------------------------------------- | ---------------- | --------------------- |
| `reservations.response_hours`        | `RESERVATION_RESPONSE_HOURS`        | a reservation request's `respondBy` (BOOK-045)                    | operations       | 1 to 168              |
| `bookings.hold_ttl_seconds`          | `BOOKING_HOLD_TTL_SECONDS`          | a hold's `expiresAt`                                              | operations       | 60 to 3,600           |
| `bookings.hold_limit_per_guest`      | `BOOKING_HOLD_LIMIT`                | the hold limit (BOOK-014)                                         | operations       | 1 to 20               |
| `leads.first_response_minutes`       | `LEAD_FIRST_RESPONSE_MINUTES`       | a new lead's due time, where its organization set none (LEAD-012) | operations       | 5 to 10,080           |
| `search.promoted_max_percent`        | `SEARCH_PROMOTED_MAX_PERCENT`       | search's promoted slots, and the cap advertising is sold under    | money            | 0 to 50               |
| `subscriptions.baseline_staff_seats` | `SUBSCRIPTION_BASELINE_STAFF_SEATS` | the seats of an organization with no subscription (ADS-020)       | money            | 1 to 100,000, or none |
| `tracking.raw_retention_hours`       | `TRACKING_RAW_RETENTION_HOURS`      | the raw position purge (TRK-037)                                  | retention        | 1 to 24               |
| `features.referral_tracking`         | `FEATURE_REFERRAL_TRACKING`         | links, arrivals, claims, attribution and the referral report      | legal compliance | `false` only          |
| `features.partner_feed`              | `FEATURE_PARTNER_FEED`              | the feed, its sync job, and a partner's standing                  | legal compliance | `false` only          |
| `features.channel_sync`              | `FEATURE_CHANNEL_SYNC`              | the channel adapter list                                          | legal compliance | `false` only          |

The ranges are in the code's catalogue and in the database's `pmtp_setting_value_valid`, and
`settings.spec.ts` tries each setting's minimum and maximum, one past each, a fraction, a
boolean and a string against the database. No range goes past what the environment itself
accepts in production (`catalogue.spec.ts`), and none lets raw positions be kept longer than
24 hours.

**The API.** `GET /admin/settings` and `GET /admin/settings/{key}` show each setting with
the environment's value, the value in force, its version, who changed it last and any change
waiting. `POST /admin/settings/{key}/changes` takes exactly one of `value`,
`followEnvironment: true` or `restoresChangeId`, with a reason. `GET /admin/setting-changes`
is every change, `state=pending` the second administrator's queue, and
`POST /admin/setting-changes/{changeId}/approvals` and `/refusals` decide one.
`GET /admin/feature-flags` lists every `FEATURE_*`. All of it is administrators' alone; a
change and an approval need a fresh step-up, and nobody impersonating changes anything.

## The condition: a switch never turns on what production refuses

A feature is on only while its environment variable turns it on **and** no switch has turned
it off. Three things hold that, each enough alone:

1. **The reader asks the environment first.** `PlatformSettings.featureOn` returns `false`
   for a feature the environment has off without reading anything stored.
   `platform-settings.spec.ts` gives it a stored `true`, a stored "follow the environment"
   and a stored `false`, with the environment off, and shows it answers `false` each time
   and makes no query.
2. **The database refuses a switch anything but `false`.** A switch's only value is "off";
   the other state is "follow the environment", which has no value. `settings.spec.ts`
   tries `true`, `0`, `1`, `null` and `"false"` for each switch, and an applied `true` with
   the environment off.
3. **The use-case refuses it first**, with `422` and the rule `switchTurnsOffOnly`.

Production refuses every gated `FEATURE_*` at boot, so there is nothing a switch could turn on
there. `catalogue.spec.ts` holds the list of flags to the environment schema: every
`FEATURE_*` variable is listed, each defaults to off, and the list says production refuses a
flag exactly when production fails to start with it on.

**Which features have a switch.** The partner feed, channel sync and referral tracking: each
stops cleanly between two requests. The others are a deployment's decision alone, and the
list says so (`switchKey: null`):

- **live tracking**, because turning it off must end every live session and stop every
  stream (INV-C), which a setting read at the next request does not do;
- **payments**, because the fee pause clock records when fee collection is off, and a
  switch that bypassed it would lapse listings for time nobody could pay in;
- **guest payments** and **third-party ad tracking**, which production never allows and
  nothing reads.

## A change (ADM-029)

- **Versioned.** Every applied change is its setting's next version, 1, 2, 3, in the order
  they were applied. The database holds it: a trigger refuses any version but the next, and
  `setting_changes_one_version` refuses two at once. Changes are taken one at a time per
  setting, under an advisory lock.
- **Audited with actor and reason.** `setting.changed` names who applied it and why;
  `setting.change_requested` and `setting.change_refused` the same for a change that waits.
  The change keeps its reason, and an approval or refusal its own.
- **Revertible.** `restoresChangeId` restores an earlier applied change's value, as a new
  version that names it; `followEnvironment: true` goes back to the environment's. A change
  never applied cannot be restored, and nor can another setting's (the database's
  `setting_changes_restores_same_setting`).
- **Never edited.** Nothing in a row changes but a waiting change's one decision, and no row
  is removed.

## Two people (ADM-032)

Every change to a `money`, `retention` or `legal_compliance` setting waits for a second
administrator, who did not ask, with a fresh step-up. Turning a feature off included: ADM-032
says "to change", and a one-person kill switch would be a reading the product owner has not
made. The emergency route that needs nobody's approval is the deployment: setting the
variable off and restarting.

- The setting waits for one decision at a time (`setting_changes_one_pending`), and a
  second request is told `409 SETTING_CHANGE_PENDING`.
- The database refuses a two-person change applied by whoever asked
  (`setting_changes_two_people`).
- Any administrator refuses one, the asker included, which is withdrawing it. It stays in
  the record and never took effect.

## Races

Each run in rounds, on separate connections, in `settings.spec.ts`:

| Race                                            | What holds                                                                       |
| ----------------------------------------------- | -------------------------------------------------------------------------------- |
| two administrators change one setting at once   | both apply, as two consecutive versions; the later version is the value in force |
| two administrators ask for a two-person change  | one waits; the other is told `SETTING_CHANGE_PENDING`                            |
| an approval and a refusal of one change at once | one decision stands, the other is told `CONFLICT`; versions stay consecutive     |

## Each setting takes effect (ADM-028)

`settings.spec.ts` changes each one and shows the next read uses it: a reservation request's
deadline, a hold's life and the hold limit, a new lead's due time and the organization's
default, search's promoted share and advertising's catalogue, the baseline seats, and the
purge deleting raw positions after one hour. A change applies to what is made after it: a
request keeps the deadline it was given.

## What is not built, and why each row is not `verified`

| Row     | Status        | What it still lacks                                                                                                                                                                                                                                                                                                                           |
| ------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ADM-028 | `in-progress` | Rate limits: the throttler's limits are fixed at boot. Risk thresholds: sign-in lockout counts belong to identity, which the settings module cannot read without a cycle. Other retention periods: sign-in attempts and verification evidence. Hold time, retention of raw positions, service levels, quotas and the promotion cap are built. |
| ADM-029 | `in-progress` | Proven for settings. The configuration that predates them is each its own versioned table with an audit row, but tax rules and subscription plan versions record no reason, and none of them is restored by naming an earlier version.                                                                                                        |
| ADM-030 | `in-progress` | First-class and off by default, proven. "Who enabled them and when" is recorded for a switch, which only turns a feature off; turning a feature on is a deployment's environment variable, recorded by the deployment, not the platform.                                                                                                      |
| ADM-031 | `in-progress` | Production refuses every gated flag at boot, outright, so none is enableable there. There is no record of gate evidence against a flag that would lift a refusal: lifting one is a code change.                                                                                                                                               |
| ADM-032 | `in-progress` | Proven for settings. Money configuration that predates them is set by one administrator with a step-up: the listing fee schedule (FEE-001), subscription plan versions, advertising rates and tax rules. Requiring a second person for those changes rules the product owner set, so it is the product owner's question.                      |

## For the product owner

1. Should the listing fee schedule, subscription plan prices, advertising rates and tax rules
   need a second administrator (ADM-032)? Each is set by one today, with a step-up.
2. Should switching a feature off need one administrator rather than two? It is two today,
   because ADM-032 says "to change"; the deployment is the route that needs nobody.

## Tests

| File                                                                 | What it proves                                                                                                                             |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/modules/settings/application/catalogue.spec.ts`                 | the catalogue against the contract and the environment schema; every flag listed, off by default, refused in production as the schema says |
| `src/modules/settings/application/platform-settings.spec.ts`         | a switch never on with the environment off, and reads nothing then; a number from the environment, a change, or the environment again      |
| `src/modules/authorization/domain/policies/setting.policies.spec.ts` | administrators only; never the asker's approval; step-up; nobody impersonating                                                             |
| `test/integration/settings.spec.ts`                                  | the database's guards, the versions, the two people, the three races, each setting taking effect, and each switch                          |
| `test/e2e/settings.e2e-spec.ts`                                      | the routes, their refusals, paging, history, restoring, the queue, the feature flags and the step-up                                       |

## Mutation runs

Each check was removed in turn, and the test meant to catch it run against the change, on
2026-12-18. A run that fails is a check the tests hold. Each of the 30 runs below failed.

| Removed or changed                                              | Run                                              | Result                                                                                                             |
| --------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `setting_changes_two_people`                                    | integration, "the word of the one who asked"     | caught                                                                                                             |
| the trigger's next-version check                                | integration, "1, 2, 3"                           | caught                                                                                                             |
| `setting_changes_one_pending` made non-unique                   | integration, "one decision per setting"          | caught                                                                                                             |
| a switch accepting `true` in the database                       | integration, "range, as the catalogue states it" | caught                                                                                                             |
| the trigger's refusal to delete                                 | integration, "keeps every change"                | caught                                                                                                             |
| `needsSecondPerson` always false                                | integration, "a second administrator on money"   | caught                                                                                                             |
| `featureOn` not asking the environment first                    | integration, "with the environment off"          | caught: following the environment turned an environment-off feature on                                             |
| the same                                                        | unit, `platform-settings.spec.ts`                | caught, for each of the three switches                                                                             |
| the setting's advisory lock                                     | integration, "two administrators at once"        | caught: two changes took one version, and `setting_changes_one_version` refused the second as an error, not a wait |
| `isNotSelf` on an approval                                      | e2e, "a second administrator"                    | caught: the asker's own approval answered `201`                                                                    |
| the same                                                        | unit, `setting.policies.spec.ts`                 | caught                                                                                                             |
| deciding only a waiting change                                  | integration, "an approval races a refusal"       | caught: the trigger refused the second decision (`0A000`), not the use-case (`CONFLICT`)                           |
| restoring only an applied change                                | integration, "never applied"                     | caught                                                                                                             |
| a reservation request's response time read from the environment | integration, BOOK-045                            | caught                                                                                                             |
| the hold limit read from the environment                        | integration, BOOK-014                            | caught                                                                                                             |
| a hold's life read from the environment                         | integration, BOOK-014                            | caught                                                                                                             |
| a new lead's first response time read from the environment      | integration, LEAD-012                            | caught                                                                                                             |
| search's promoted share read from the environment               | integration, SEA-022                             | caught                                                                                                             |
| the advertising catalogue's cap read from the environment       | integration, SEA-022                             | caught                                                                                                             |
| the baseline staff seats read from the environment              | integration, ADS-020                             | caught                                                                                                             |
| the raw position retention read from the environment            | integration, TRK-037                             | caught                                                                                                             |
| the feed sync job ignoring the switch                           | integration, "partner feed off"                  | caught                                                                                                             |
| the feed ignoring the switch                                    | integration, "partner feed off"                  | caught                                                                                                             |
| a partner's standing ignoring the switch                        | integration, "partner feed off"                  | caught                                                                                                             |
| attribution ignoring the switch                                 | integration, "referral tracking off"             | caught                                                                                                             |
| links, arrivals and claims ignoring the switch                  | integration, "referral tracking off"             | caught                                                                                                             |
| the referral report ignoring the switch                         | integration, "referral tracking off"             | caught                                                                                                             |
| the channel adapter list ignoring the switch                    | integration, "channel sync"                      | caught, in both environments                                                                                       |
| a switch's `effective` ignoring the environment                 | e2e, "never on"                                  | caught, on the second run                                                                                          |
| the flag list's `enabled` ignoring the switch                   | e2e, "never on"                                  | caught                                                                                                             |

Two runs needed a second go, and neither first run counts as evidence:

- The first unit run of the approval mutation filtered on a word no test title holds, so no
  test ran.
- The first run of the presenter mutation survived. No test read a switch's `effective`
  with the environment off. The e2e test now reads channel sync, which is off in its
  environment and never switched, and expects `effective: false`; the second run failed.

The referral report's mutation would have survived the tests as first written. The switch
test now also asks for the report while the switch is off, and again after it follows the
environment.
