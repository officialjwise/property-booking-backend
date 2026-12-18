#!/usr/bin/env node
/**
 * Squash-merges one pull request, the way CLAUDE.md ("Merging") says, and
 * nothing else.
 *
 *   node scripts/merge-pr.mjs <number> [--body-file <path>]
 *
 * It merges only when every check has passed and GitHub calls the pull
 * request MERGEABLE, and only the head commit those checks ran on
 * (`--match-head-commit`). Every job in `.github/workflows/ci.yml` must be
 * among those checks, by name: the repository has no branch protection and
 * so no required checks, and a job whose check had not registered yet would
 * otherwise not be waited for. The commit is `<title> (#<number>)`, with the
 * body from `--body-file`, or else the bodies of the pull request's commits.
 *
 * **It never deletes a branch itself.** `gh pr merge --delete-branch` does,
 * and only after GitHub has merged. On 2026-12-17 a hand-written helper piped
 * `gh pr merge` through `tail`, so a merge GitHub refused as CONFLICTING
 * still exited 0, and the `git push --delete` chained after it removed #70's
 * branch and closed the pull request. Every failure here stops the script
 * with a non-zero exit, before anything is removed.
 *
 * `--repo` is passed so that gh deletes only the remote branch: it touches no
 * local checkout, which a worktree holding `main` would refuse.
 *
 * No dependencies; `gh` must be signed in. `test/unit/merge-script.spec.ts`
 * runs it against a stub `gh`.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** How long to wait for GitHub to work out whether the pull request merges. */
const MERGEABLE_ATTEMPTS = 10;
const MERGEABLE_WAIT_MS = 3_000;
const PASSED = new Set(['pass', 'skipping']);
const CI_WORKFLOW = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '.github',
  'workflows',
  'ci.yml',
);

/**
 * The name each job in the CI workflow reports its check under: its `name:`,
 * or its key when it has none. Read from the file, so the list cannot drift.
 */
export function requiredChecks(workflow) {
  const names = [];
  let inJobs = false;
  let job = null;
  const flush = () => {
    if (job) names.push(job.name ?? job.key);
  };
  for (const line of workflow.split('\n')) {
    if (/^\S/.test(line)) {
      flush();
      job = null;
      inJobs = /^jobs:\s*$/.test(line);
      continue;
    }
    if (!inJobs) continue;
    const key = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (key) {
      flush();
      job = { key: key[1], name: null };
      continue;
    }
    const name = /^ {4}name:\s*(.+?)\s*$/.exec(line);
    if (job && name && job.name === null) job.name = name[1].replace(/^(['"])(.*)\1$/, '$2');
  }
  flush();
  return names;
}

function stop(message) {
  process.stderr.write(`merge-pr: ${message}\nNothing was merged and no branch was deleted.\n`);
  process.exit(1);
}

/** Runs gh and returns its standard output, or the output it printed before a non-zero exit. */
function gh(args, { allowFailure = false } = {}) {
  try {
    return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    if (allowFailure && typeof error.stdout === 'string' && error.stdout.trim() !== '') {
      return error.stdout;
    }
    const said = `${error.stderr ?? ''}`.trim() || error.message;
    throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${said}`);
  }
}

const json = (args, options) => JSON.parse(gh(args, options));
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function parseArguments(argv) {
  const [number, ...rest] = argv;
  if (!/^[1-9][0-9]*$/.test(number ?? '')) {
    stop('usage: node scripts/merge-pr.mjs <number> [--body-file <path>]');
  }
  let bodyFile = null;
  for (let index = 0; index < rest.length; index += 1) {
    if (rest[index] === '--body-file' && rest[index + 1]) {
      bodyFile = rest[(index += 1)];
    } else {
      stop(`unknown argument ${rest[index]}`);
    }
  }
  return { number, bodyFile };
}

/** The squash commit's body: every commit's own body, with one set of trailers at the end. */
function bodyOf(commits) {
  const trailers = new Set();
  const parts = commits.map((commit, index) => {
    const lines = `${commit.messageBody ?? ''}`.trim().split('\n');
    const own = lines.filter((line) => {
      if (/^Co-Authored-By:/i.test(line)) {
        trailers.add(line.trim());
        return false;
      }
      return true;
    });
    const text = own.join('\n').trim();
    // The first commit's headline is the pull request's title; later ones say what they add.
    return index === 0 ? text : [commit.messageHeadline, text].filter(Boolean).join('\n\n');
  });
  return [...parts.filter(Boolean), [...trailers].join('\n')].filter(Boolean).join('\n\n');
}

function main() {
  const { number, bodyFile } = parseArguments(process.argv.slice(2));
  const repo = json(['repo', 'view', '--json', 'nameWithOwner']).nameWithOwner;
  const on = ['--repo', repo];

  let view = null;
  for (let attempt = 1; attempt <= MERGEABLE_ATTEMPTS; attempt += 1) {
    view = json([
      'pr',
      'view',
      number,
      ...on,
      '--json',
      'state,mergeable,headRefOid,title,commits',
    ]);
    if (view.mergeable !== 'UNKNOWN') {
      break;
    }
    sleep(MERGEABLE_WAIT_MS);
  }
  if (view.state !== 'OPEN') {
    stop(`#${number} is ${view.state}, not open.`);
  }
  if (view.mergeable !== 'MERGEABLE') {
    stop(`GitHub calls #${number} ${view.mergeable}. Rebase it onto main and let CI run again.`);
  }

  // Checks on the head commit just read; `--match-head-commit` refuses a newer one.
  const checks = json(['pr', 'checks', number, ...on, '--json', 'name,bucket'], {
    allowFailure: true,
  });
  const unfinished = checks.filter((check) => !PASSED.has(check.bucket));
  if (checks.length === 0) {
    stop(`#${number} has no checks. Never merge before the checks are green.`);
  }
  if (unfinished.length > 0) {
    const list = unfinished.map((check) => `${check.name}: ${check.bucket}`).join(', ');
    stop(`#${number} is not green (${list}). Never merge red.`);
  }
  const required = requiredChecks(readFileSync(CI_WORKFLOW, 'utf8'));
  if (required.length === 0) {
    stop(`no jobs found in ${CI_WORKFLOW}. Never merge before the checks are green.`);
  }
  const missing = required.filter((name) => !checks.some((check) => check.name === name));
  if (missing.length > 0) {
    stop(
      `#${number} has no check for ${missing.join(', ')} yet. Never merge before the checks are green.`,
    );
  }

  const directory = mkdtempSync(join(tmpdir(), 'merge-pr-'));
  let failure = null;
  try {
    const body = join(directory, 'body.md');
    writeFileSync(body, bodyFile ? readFileSync(bodyFile, 'utf8') : `${bodyOf(view.commits)}\n`);
    gh([
      'pr',
      'merge',
      number,
      ...on,
      '--squash',
      '--delete-branch',
      '--match-head-commit',
      view.headRefOid,
      '--subject',
      `${view.title} (#${number})`,
      '--body-file',
      body,
    ]);
  } catch (error) {
    failure = error;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }

  // What happened is what GitHub says, not what gh's exit code says.
  const after = json(['pr', 'view', number, ...on, '--json', 'state,mergeCommit']);
  if (after.state !== 'MERGED') {
    stop(failure ? failure.message : `gh reported success, but #${number} is ${after.state}.`);
  }
  if (failure) {
    process.stderr.write(
      `merge-pr: #${number} merged as ${after.mergeCommit.oid}, but gh then failed: ` +
        `${failure.message}\nIts branch may still exist. Check it on GitHub; do not delete it ` +
        `from a script.\n`,
    );
    process.exit(1);
  }
  process.stdout.write(`#${number} merged as ${after.mergeCommit.oid}\n`);
}

// Run when executed, not when a test imports `requiredChecks`.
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
