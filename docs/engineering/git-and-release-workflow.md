# Git and release workflow

The frontend is built against released artefacts, so releases are the interface between
two people's work. That is what the ceremony here is for.

## Branches

```
main                 always releasable, protected, never committed to directly
feat/<area>-<short>  a new capability
fix/<area>-<short>   a defect
chore/<short>        tooling, dependencies, documentation
```

Area is the module: `feat/booking-hold-ttl`, `fix/auth-refresh-rotation`,
`chore/bump-nest`.

Branch from `main`, rebase on `main`, squash merge back. One slice per branch. A branch
that touches four modules is four branches.

## Commits

Conventional Commits. Scope is the module. Requirement IDs in the body.

```
feat(booking): hold inventory with a configurable time to live

Claims dated inventory under an exclusion constraint so two concurrent
requests for the last unit cannot both succeed. The hold expires on a
reaper pass and is also released by the constraint check at the next
competing request, so a stalled worker cannot block inventory.

Satisfies: BOOK-008, BOOK-010, BOOK-012, BOOK-016
Evidence: INV-A1, INV-A4, INV-A5
```

Types: `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `build`, `ci`, `chore`.

A breaking API change carries `!` and a `BREAKING CHANGE:` footer saying exactly what
moved, because that footer becomes the release note the frontend engineer reads.

Rules:

- Imperative subject, under 72 characters, no trailing full stop.
- The body says **why**. The diff already says what.
- One logical change per commit. "Fix tests" squashed into a feature hides the fix.
- Never commit a secret, a `.env`, a credential or a real personal record.

## Pull requests

Every change goes through one, including your own. The template asks for the requirement
IDs, the invariants touched and the evidence, and those fields are the review.

CI must be green: format, lint, types, build, migrations up and down, all three suites,
the API contract drift check, dependency audit and secret scan.

A reviewer is looking for:

1. Is the invariant evidence real, and does the test actually fail without the fix?
2. Is authorization enforced in the use-case, not only on the route?
3. Does the migration do what the description says, line by line?
4. Does anything leak: a stack trace, an entity, a coordinate, a token?
5. Is the contract change intentional and versioned?

## Versioning

Semantic versioning, and the version means the **API contract**, not the codebase.

| Bump  | When                                                                                                                                                      |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Major | A breaking contract change: a field removed or renamed, an error code removed, an enum value changed, a field that became required, a status code changed |
| Minor | A new endpoint, a new optional field, a new error code, a new enum value                                                                                  |
| Patch | A fix with no contract change                                                                                                                             |

Adding an enum value is a minor bump but still worth calling out: a client with an
exhaustive switch will not handle it.

## Releasing

```bash
git checkout main && git pull
pnpm verify              # the gate, run locally first
git tag -a v0.2.0 -m "v0.2.0"
git push origin v0.2.0
```

Tag a commit CI has passed on: `main`'s head once its CI run has finished green.

Pushing the tag runs the release workflow, which:

1. Checks that CI passed on the tagged commit, before it installs, builds or publishes
   anything (`scripts/release-gate.mjs`). It does not run the suite again: CI already ran
   it on this commit, on a clean checkout. It fails the release, and does not wait, unless
   all of these hold:
   - CI ran on the commit as a `push` or a manual `workflow_dispatch`, both of which
     check out the commit itself. A pull request's run tested a merge of it into `main`,
     so it does not count. Of those runs, the latest decides.
   - That run has finished, and succeeded.
   - Every job in `.github/workflows/ci.yml`, by name, has a check run from that run on
     the commit, concluded `success`. A job with no check run fails the release, and so
     does one that was skipped.
2. Builds, and migrates a database for the contract.
3. Stamps the version from the tag onto every package.
4. Regenerates the OpenAPI document and the Postman collection for that exact build.
5. Packs the contracts and refuses a tarball without its types.
6. Publishes `@officialjwise/property-booking-contracts` to GitHub Packages.
7. Creates the GitHub release, attaching `openapi.json`, the Postman collection and the
   contracts tarball.

Nothing publishes from a branch. A release that has not passed its own gate is not a
release.

**When the gate refuses.** Nothing has been published, so nothing needs undoing:

- **CI is still running on the commit:** wait for it, then re-run the release job.
- **CI's run on the commit was cancelled:** re-run it, wait for green, then re-run the
  release job. This happens on `main` when the next merge lands before the run finishes,
  because CI cancels a run in progress on the same branch.
- **CI failed on the commit:** it is not a release. Fix it on `main`.
- **CI never ran on the commit:** see Hotfixes.

## What the frontend engineer gets

Three things, from every tagged release:

| Artefact               | Use                                                   |
| ---------------------- | ----------------------------------------------------- |
| The contracts package  | Typed enums, error codes, money and date helpers      |
| `openapi.json`         | Generate a client, or import into Postman or Insomnia |
| The Postman collection | Ready-to-run requests, grouped by area, auth wired up |

```bash
# .npmrc
@officialjwise:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

```bash
pnpm add @officialjwise/property-booking-contracts@0.2.0
```

The contract is also committed at `docs/api/openapi.json`, so a contract change appears
in the pull request diff where a reviewer can see it. CI fails if the committed copy
drifts from the implementation.

## Hotfixes

Branch from the tag, fix, and push the branch. CI runs on pushes to `main` alone, and a
pull request's run does not test the commit itself, so run CI on the branch by hand,
`gh workflow run ci.yml --ref <branch>`, and wait for it to pass. Then tag that commit,
release, and merge back to `main`. A hotfix that never returns to `main` is a regression
scheduled for the next release.

## Tell the frontend

When a release changes the contract, say so directly rather than relying on them
noticing a new tag: the version, what changed, and whether anything needs a code change
on their side. The release notes are the record; the message is the courtesy.
