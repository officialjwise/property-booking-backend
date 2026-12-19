#!/usr/bin/env node
/**
 * The release job's gate: CI passed on the exact commit being released.
 *
 *   node scripts/release-gate.mjs <commit-sha>
 *
 * The release job does not run the suite again. It runs on a clean checkout
 * of a commit CI has already run on, so a second run bought only flake
 * detection, for 33 minutes. What it must not do is assume CI ran: a tag
 * can be pushed at any commit, including one CI never ran on, one whose run
 * was cancelled, one still running, and the head of a pull request, whose
 * run tested a merge of it into `main` rather than the commit itself.
 *
 * So this passes only when all of these hold, and fails closed otherwise:
 *
 *  1. The CI workflow ran on this commit as a `push` or a manual
 *     `workflow_dispatch`, which check out the commit itself. A
 *     `pull_request` run does not count. Of those runs, the latest decides.
 *  2. That run has finished.
 *  3. Every job in `.github/workflows/ci.yml`, as the tagged commit has it,
 *     has a check run in that run's check suite, by name, for this commit,
 *     and every one of them concluded `success`. A job with no check run is
 *     a failure, never a pass: there is no branch protection, so nothing
 *     else would notice a job that never reported. `skipped` is a failure
 *     too: no CI job is conditional, so a skipped one did not run.
 *
 * It prints what it found, and exits 1 naming each missing, unfinished or
 * failed check. It never waits: re-run the release job once CI has finished.
 *
 * No dependencies; `gh` must be signed in, as `GH_TOKEN` is in Actions, with
 * `actions: read` and `checks: read`. `test/unit/release-gate.spec.ts` runs
 * it against a stub `gh`.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requiredChecks } from './merge-pr.mjs';

const CI_WORKFLOW_FILE = 'ci.yml';
const CI_WORKFLOW = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '.github',
  'workflows',
  CI_WORKFLOW_FILE,
);
/** Events whose runs check out the commit itself. */
const EXACT_COMMIT_EVENTS = new Set(['push', 'workflow_dispatch']);

function stop(message) {
  process.stderr.write(`release-gate: ${message}\n`);
  process.exit(1);
}

function api(path) {
  const out = execFileSync('gh', ['api', '-H', 'Accept: application/vnd.github+json', path], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return JSON.parse(out);
}

/**
 * The decision, apart from the network: what was found, and every reason it
 * is not enough. An empty `problems` is the only pass.
 */
export function judge({ sha, required, runs, checkRuns }) {
  const problems = [];
  const exact = runs
    .filter((run) => run.head_sha === sha && EXACT_COMMIT_EVENTS.has(run.event))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id);
  const run = exact[0] ?? null;
  if (run === null) {
    const others = runs.filter((r) => r.head_sha === sha).map((r) => r.event);
    problems.push(
      `CI never ran on ${sha} as a push or a manual run` +
        (others.length > 0 ? ` (only as: ${[...new Set(others)].join(', ')})` : '') +
        '. Release a commit CI has passed on main.',
    );
    return { run: null, problems };
  }
  if (run.status !== 'completed') {
    problems.push(`CI run ${run.id} on ${sha} is ${run.status}, not finished.`);
  } else if (run.conclusion !== 'success') {
    problems.push(`CI run ${run.id} on ${sha} concluded ${run.conclusion}.`);
  }
  if (required.length === 0) {
    problems.push(`no jobs found in ${CI_WORKFLOW_FILE}; nothing proves this commit.`);
  }
  for (const name of required) {
    const found = checkRuns.filter((check) => check.name === name);
    if (found.length === 0) {
      problems.push(`missing: "${name}" has no check run in CI run ${run.id}.`);
      continue;
    }
    for (const check of found) {
      if (check.head_sha !== sha) {
        problems.push(`"${name}" ran on ${check.head_sha}, not ${sha}.`);
      } else if (check.status !== 'completed') {
        problems.push(`pending: "${name}" is ${check.status}.`);
      } else if (check.conclusion !== 'success') {
        problems.push(`failed: "${name}" concluded ${check.conclusion}.`);
      }
    }
  }
  return { run, problems };
}

function main() {
  const sha = process.argv[2];
  if (!sha || !/^[0-9a-f]{40}$/.test(sha)) {
    stop('give the full 40-character commit sha being released.');
  }
  const required = requiredChecks(readFileSync(CI_WORKFLOW, 'utf8'));
  const repo = process.env.GITHUB_REPOSITORY ?? '{owner}/{repo}';
  const { workflow_runs: runs } = api(
    `repos/${repo}/actions/workflows/${CI_WORKFLOW_FILE}/runs?head_sha=${sha}&per_page=100`,
  );
  const latest = judge({ sha, required, runs, checkRuns: [] }).run;
  const checkRuns =
    latest === null
      ? []
      : api(
          `repos/${repo}/check-suites/${latest.check_suite_id}/check-runs?filter=latest&per_page=100`,
        ).check_runs;
  const { run, problems } = judge({ sha, required, runs, checkRuns });

  process.stdout.write(`Commit ${sha}\n`);
  if (run)
    process.stdout.write(`CI run ${run.id} (${run.event}): ${run.status}, ${run.conclusion}\n`);
  for (const name of required) {
    const check = checkRuns.find((c) => c.name === name);
    process.stdout.write(
      `  ${name}: ${check ? `${check.status}, ${check.conclusion ?? 'no conclusion'}` : 'MISSING'}\n`,
    );
  }
  if (problems.length > 0) {
    stop(`not releasing.\n  ${problems.join('\n  ')}`);
  }
  process.stdout.write(`CI passed on ${sha}: every one of ${required.length} jobs succeeded.\n`);
}

// Run when executed, not when a test imports `judge`.
if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  try {
    main();
  } catch (error) {
    stop(error.message);
  }
}
