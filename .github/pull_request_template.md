## What changed

<!-- One or two sentences. What does this do that the codebase could not do before? -->

## Requirements

<!-- Requirement IDs from SRS-PMTP-001 this satisfies, for example ACC-011, ORG-018.
     Put "none" for a chore, and say why. -->

Satisfies:

## Invariants touched

<!-- Tick only what this change actually affects, and link the evidence test for each. -->

- [ ] INV-A inventory is never double-sold
- [ ] INV-B payment accounting is auditable
- [ ] INV-C tracking is consented and revocable
- [ ] INV-D listing authority
- [ ] INV-E partner scope and integration claims
- [ ] None of the above

Evidence:

## Checklist

- [ ] `pnpm verify` passes locally
- [ ] Migration is hand-written, reviewed line by line, and runs on a fresh and a populated database
- [ ] New or changed types are exported from `packages/contracts`
- [ ] Authorization is enforced in the use-case, with a negative test for every identifier route
- [ ] `pnpm docs:api` run, and the OpenAPI and Postman changes are in this PR
- [ ] `docs/requirements/traceability-matrix.md` updated
- [ ] No secret, credential, token or precise coordinate is logged or committed

## Contract impact

<!-- Does this change anything a frontend client depends on? If yes, say exactly what,
     and whether it needs a major version. "No" is a fine answer. -->

## Anything a reviewer should look at closely

<!-- The part you are least sure about. Saying "nothing" is rarely true. -->
