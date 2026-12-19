# ADR-0007: Vitest with SWC as the test runner

- **Status:** Accepted
- **Date:** 2026-12-02
- **Requirements:** NFR-047, VER-001

## Context

Jest is the conventional choice for a NestJS project and was the starting point here:
four projects for unit, integration, end-to-end and smoke, with `ts-jest`.

It failed on the first test that imported a decorated service:

```
Must use import to load ES Module: .../@nestjs/common/index.js
  - Use Node v24.9+ where Jest supports require(esm) natively
```

NestJS 12 ships ESM only. Node 22 supports `require()` of ESM, which is why the
application itself runs happily in CommonJS (ADR-0006), but Jest's module registry
intercepts `require` and its own implementation does not support ESM until Node 24.9.

So the choice was: pin the project to a Node version that is not yet the default, make
Jest transform the ESM packages inside `node_modules` down to CommonJS, or change runner.

## Options

**Require Node 24.9+.** Leaves Jest in place. Constrains every developer machine, every
CI image and the deployment target to a version newer than the current LTS, for a test
runner's benefit. The application has no such need.

**Transform `node_modules` with Jest.** Relax `transformIgnorePatterns` so the ESM NestJS
packages are compiled to CommonJS at test time. Slow, and fragile in a specific way: it
breaks whenever a dependency uses `import.meta` or top-level await, and the failure
surfaces as an obscure syntax error inside someone else's package.

**Vitest.** ESM-native, so the ESM packages load as themselves rather than being
down-levelled. Needs SWC rather than its default esbuild transform, because esbuild does
not emit decorator metadata and the DI graph depends on it.

## Decision

Vitest, with `unplugin-swc` for the transform.

- SWC reads `experimentalDecorators` and `emitDecoratorMetadata` from `tsconfig.json`, so
  `design:paramtypes` is emitted and NestJS and TypeORM resolve constructor types.
- One config per suite: `vitest.config.mts`, `vitest.integration.config.mts`,
  `vitest.e2e.config.mts`, `vitest.smoke.config.mts`, sharing a base. Separate files
  rather than a projects array, because the per-suite settings genuinely differ and the
  arrangement is stable across runner versions.
- `.mts` extensions so the configs load as ESM without a warning.
- The contracts package resolves to its source in tests, so a suite never runs against a
  stale `dist` and a contract change is caught immediately.
- `globals: true`, keeping test files free of runner imports and portable if this is ever
  revisited.
- Integration and end-to-end suites run single-threaded, sharing one database.

## Consequences

**Good.** Works on Node 22 LTS. The runner matches what the packages actually ship. The
suite is fast: 137 tests across three suites in roughly six seconds. SWC is substantially
faster than `ts-jest`. The migration from Jest was almost entirely configuration, because
`describe`, `it` and `expect` are compatible.

**Bad.** Less familiar to engineers who have only used Jest, though the API is close
enough that the difference rarely surfaces. Vitest's own configuration moves between
majors, as the `poolOptions` rename during this work showed, so a version bump needs the
configs read rather than skimmed. The SWC plugin is one more moving part between source
and test.

**Revisit** if Node 24.9+ becomes the baseline and there is a reason to prefer Jest, or
if the SWC transform causes a metadata problem that is not reproducible under `tsc`. In
both cases the test files themselves need no change, which is why `globals: true` is set.

## Amendment, 2026-12-19: the integration suite runs in parallel

The status and the decision stand. One line of the decision no longer describes the
integration suite: "Integration and end-to-end suites run single-threaded, sharing one
database". The end-to-end suite still does.

- **The integration suite runs its files in parallel, one database per worker.** Each
  database is created and migrated by the global setup and dropped after the run, and
  each worker has its own Redis index (`test/test-workers.ts`). It had grown to 25 minutes
  of CI's 60-minute Tests job, run one file at a time.
- **Its config holds two projects:** a parallel lane, and a serial lane that runs alone
  afterwards. It is still one config file per suite, so "separate files rather than a
  projects array" stands as written: that was about one array for every suite.
- `docs/engineering/testing-strategy.md` says what a worker has to itself, what the
  workers share, and which files are in the serial lane and why.
  `docs/requirements/evidence/parallel-integration-suite.md` shows that the INV-A proofs
  and the forced lost races still fail without their guards, run beside other workers.
