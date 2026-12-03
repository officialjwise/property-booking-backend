# Phase 5 status: not started

Prompt: [`../../prompts/phase-05-leads-viewings-tracking.md`](../../prompts/phase-05-leads-viewings-tracking.md).
Written on 2026-12-03 at the end of an unattended run that merged phases 2, 3 and 4
(pull requests #14, #15 and #16).

## Why it was not started

The run was told to work phases 3, 4 and 5 in order, and to stop at a phase boundary with
`main` green if it ran short. It stopped after phase 4 for two reasons.

**Phase 5 is larger than phases 3 and 4 together.** It covers:

- LEAD-001 to 026, TRK-001 to 042, MSG-001 to 011 and DAT-002;
- all ten INV-C items, each needing a proof of no delivery by any channel after its cause,
  including replayed samples and reconnects;
- realtime authorization tested on two application nodes sharing a broker.

There was not enough working budget left in the session to reach its definition of done.
Half of it on a branch, with INV-C evidence partly written, would mislead the next session
more than a clean start.

**Two of its requirements cannot be closed by an engineer working alone.**

## Needs a human before or during phase 5

1. **LEAD-018 is `[GATE-LEGAL]`.** The words that describe an accepted offer must come from
   counsel in the operating jurisdiction, not be invented: "subject to contract, due
   diligence and legal completion" is the brief, not the copy (see
   `docs/requirements/srs-reference.md`). Build the offer flow with the copy in one
   reviewed place, and leave LEAD-018 `in-progress` until the wording is signed off.
2. **`FEATURE_LIVE_TRACKING` stays off until the data protection impact assessment is
   signed off.** The flag exists (`env.schema.ts`, default `false`). Phase 5 builds tracking
   behind it and must not enable it anywhere that holds real personal data.
3. ~~**Two-node realtime tests need a second application instance in CI.**~~ Done after
   this was written. `test/realtime/two-nodes.ts` starts the built `dist/main.js` twice,
   as separate processes sharing the test database and Redis; `pnpm test:realtime` runs
   the suite, `pnpm verify` includes it, and CI runs it in the Tests job straight after
   the step that boots the artifact. A smoke test proves both nodes report healthy and
   that a sign-out on one is refused on the other at once. It added about twenty seconds.

## Resolved: the latency check is sensitive to the machine it runs on

Decided after this was written: the check now runs only where the hardware is controlled.
It moved to `test/performance/search-performance.spec.ts`, out of the integration glob and
out of `pnpm verify`, into its own CI job, **Search latency at catalogue scale**. The
budgets are unchanged at 400 and 600 ms and a miss fails the pull request.
`pnpm test:performance` still runs it locally, to measure. The original account follows.

`test/integration/search-performance.spec.ts` (NFR-001, NFR-002) ran inside `pnpm verify`.
On CI it measures search p95 at 177 ms and the map at 70 ms, against budgets of 400 and
600 ms. On the development laptop, where Docker's VM has 1.9 GiB of memory and other
applications share the CPU, the same code has measured from 234 ms to over 1 s.
Search failed its budget in two of the last five local runs.

It was neither loosened nor made report-only, because the phase 4 prompt asks for a check
that fails. Options for a human:

- give Docker more memory locally;
- run the check only where the hardware is controlled (CI), and report-only elsewhere;
- leave it as it is and rerun when the machine is quiet.

Each is reversible.

## Already in place for it

- **Address release.** `AddressReleaseGrounds` (phase 3) is the seam through which an
  accepted viewing will release a listing's precise address. It refuses everyone until
  phase 5 registers the ground (PROP-037 stays `in-progress` until then).
- **Revisions and events.** `ListingRevisionEntity` and `listing.revised` (phase 4) mean
  an enquiry can record the listing revision in force (LEAD-003).
- **Membership and licensing.** `OrganizationQueries`, `AgentLicences` and the membership
  resolver give lead and viewing assignment its eligibility checks (LEAD-009 to LEAD-011,
  TRK-010).
- **Organization status.** `OrganizationStatusHooks` (phase 4) lets tracking terminate
  sessions inside a suspension's own transaction (INV-C5), as search already does.
- **Contact disclosure.** Search results and the public read carry no contact details
  today (LEAD-023 starts from a closed position).

## Where to start

Read ADR-0003 in full, then build in the prompt's order: enquiries and leads, offers,
viewings, then tracking last, behind the flag. Write the INV-C evidence tests before the
session transport, because they define it.
