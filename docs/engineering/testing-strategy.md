# Testing strategy

Six suites. The question for any new test is not "what level is this" but "where could
this actually fail, and can the suite see that failure?"

| Suite       | Runs against                                  | Speed | Command                 |
| ----------- | --------------------------------------------- | ----- | ----------------------- |
| unit        | Nothing. Pure logic                           | ~1s   | `pnpm test:unit`        |
| integration | Real Postgres, real Redis                     | ~3s   | `pnpm test:integration` |
| e2e         | The booted app over HTTP                      | ~2s   | `pnpm test:e2e`         |
| realtime    | Two processes of the built app, one DB, Redis | ~20s  | `pnpm test:realtime`    |
| performance | 250,000 listings in the real index            | mins  | `pnpm test:performance` |
| smoke       | A deployed environment                        | ~1s   | `pnpm test:smoke`       |

`pnpm verify` runs unit, integration, e2e and realtime. Performance runs in CI as its own
job and not in `verify`; see below.

Runner: Vitest. The NestJS 12 packages ship as ESM only, and Jest cannot require ESM on
Node 22. SWC provides the decorator metadata that NestJS and TypeORM need. See ADR-0007.

## Unit

Pure functions and domain rules. No database, no Redis, no network, no filesystem, no
real clock.

Lives beside the code as `*.spec.ts`, or in `test/unit/` when it covers the contracts
package.

Good unit tests here: money arithmetic and rounding, date and time-zone logic, policy
evaluation, state machine transitions, the error status table, the redaction list, the
idempotency digest.

**If a test needs a database, it is not a unit test.** Do not mock the database to make it
one: a mock agrees with whatever the code does, and the thing worth testing is whether
the database agrees.

## Integration

Real Postgres and real Redis, against the schema the migrations produce. This is where
the invariants are proven, because they are enforced by the engine.

The global setup drops the schema and re-runs every migration, so each integration run
also proves the migration path. Tables are truncated between tests. The suite runs in
band, so concurrency tests control contention themselves.

Belongs here:

- Constraint behaviour: exclusion, unique, check, trigger
- Transaction semantics, including rollback
- Concurrency: two callers racing for the last unit
- Repository queries and their indexes
- Anything with `FOR UPDATE`, `SKIP LOCKED` or an isolation level
- The outbox relay, including retry, backoff and the dead letter path

```ts
it('lets exactly one of many concurrent identical requests through', async () => {
  const results = await Promise.allSettled(
    Array.from({ length: 5 }, () => service.claim({ ...request, requestDigest: body })),
  );

  expect(results.filter(isClaimed)).toHaveLength(1);
});
```

## End-to-end

The whole application over HTTP, assembled by the same `createApp()` that production
uses. An e2e test that assembles the app differently is testing a different application.

Belongs here: the full request pipeline, authentication and authorization as a caller
experiences them, the error envelope, headers, validation rejection, idempotent replay,
and the happy path of each workflow.

Every identifier-bearing endpoint gets a negative authorization test here: a caller from
another organization, another partner and no session at all.

## Realtime

Two instances of the built application, `dist/main.js` started twice as separate
processes by `test/realtime/two-nodes.ts`, sharing the test database and Redis the way two
containers behind a load balancer share them. Anything one node learns from the other
went through Postgres or Redis, because they share nothing else. Two Nest applications in
one test process would share a heap, and a test could pass there that production fails.

Belongs here: anything whose correctness depends on which node a client is connected to.
A live stream authorized on one node while the revocation happens on the other, a
subscriber that must stop receiving when a session it does not hold is terminated, a
reconnect landing on a different node (ADR-0003).

The suite needs `dist`, so it runs after `pnpm build`; `pnpm verify` builds first. In CI
it runs in the Tests job right after the step that boots the artifact.

The nodes run on the system clock, so fixtures made for them through the in-process
harness start its fixed clock at the real time: `bootApplication(new Date().toISOString())`.

## Performance

The latency budgets measured at catalogue scale: search p95 within 400 ms and a map
viewport within 600 ms over 250,000 listings (NFR-001, NFR-002). The test fails when a
budget is missed.

Two dated searches miss those targets, and are held to wider ceilings instead: a stay
nobody can have anywhere in the country (2,500 ms), and the map of a city holding every
short stay (1,600 ms). Both ask about all 62,500 short stays one calendar at a time. The
ceilings catch a regression; they do not meet the requirement, so NFR-002 and SEA-012 are
`in-progress`. Phase 4's evidence, at its end, has the figures and the way to meet them.

It runs in CI as its own job, **Search latency at catalogue scale**, and not in `pnpm
verify`. On CI's runner it measures search near 177 ms; on a laptop with Docker's VM at
1.9 GiB and other applications sharing the CPU the same code measured from 234 ms to over
a second, so a local failure described the machine rather than the code. A check that is
often red for no reason teaches everyone to ignore red. Moving it did not loosen it: the
budgets are the same, and a miss fails the pull request.

Run it locally with `pnpm test:performance` to measure, ideally with the machine quiet.

## Smoke

Runs against an already-deployed environment immediately after a release, answering one
question: is the thing we just deployed alive and serving the build we think it is?

Read-only. No database connection, no fixtures, no writes, so it is safe against
production.

```bash
SMOKE_BASE_URL=https://staging.example.com \
SMOKE_EXPECTED_COMMIT=$GITHUB_SHA \
pnpm test:smoke
```

Skips cleanly when `SMOKE_BASE_URL` is unset, so it costs nothing locally.

## Rules that apply everywhere

**Test behaviour, not implementation.** A test that breaks when you rename a private
method was testing the wrong thing.

**No wall-clock dependence.** Inject `FixedClock` and advance it. A hold expiry test takes
a millisecond, not fifteen minutes, and never flakes on a slow machine.

**Deterministic fixtures.** Fixed UUIDs, fixed dates, synthetic data. A fixture you can
quote in a bug report is worth more than a realistic one. No real personal data in any
environment, ever.

**No flaky tests.** Fix it or delete it; never retry it into a pass. A quarantined test
blocks release of the feature it covers, because an unproven feature is an unproven
feature.

**Name the invariant.** A test proving INV-A says so in its name or describe block, so
`grep INV-A` finds every proof.

**Coverage is a diagnostic, not a target.** A percentage goal produces tests that execute
lines without asserting anything. What is mandatory is different: every state machine
transition, every authorization rule, every money path and every invariant.

## What must have a test

Non-negotiable, from SRS-PMTP-001 section 29:

- Every state machine transition, including the illegal ones being refused
- Every authorization rule, with a negative case
- Cross-organization and cross-partner denial on every identifier route
- The publish gate, denied once per condition
- Concurrent holds for the last unit
- Confirmed booking non-overlap under repeated high-concurrency calls
- Valid, duplicate, forged and out-of-order payment webhooks
- Refund and commission idempotency
- Tracking termination by each of the seven causes, with no delivery afterwards
- Retention purges, with counts recorded
- Corrupted upload, provider outage, Redis loss, replayed queue job
- Reports that never mix lead, booking and payment counts in one figure

## Reporting a result

Record the exact command and its output. A test that did not run is not a pass, and no
release note may claim a result with no recorded output. CI uploads JUnit output for
every run.
