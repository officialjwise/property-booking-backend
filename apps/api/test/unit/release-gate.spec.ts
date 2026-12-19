import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * `scripts/release-gate.mjs`, run against a stub `gh` that serves recorded
 * API answers. The release job no longer runs the suite; this gate is what
 * stands between a tag and a published package, so every way CI can fail
 * to have passed on the tagged commit must stop it, and only a finished,
 * successful run of every CI job on that exact commit may pass.
 */
const SCRIPT = resolve(__dirname, '../../../../scripts/release-gate.mjs');
const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);

const CI_JOBS = [
  'Format, lint and types',
  'Tests',
  'Search latency at catalogue scale',
  'API contract is current',
  'Security checks',
];

const STUB_GH = `#!/bin/bash
printf '%s\\n' "$*" >> "$STUB/gh-calls"
path="\${@: -1}"
case "$path" in
  *"/actions/workflows/ci.yml/runs?"*) cat "$STUB/runs.json"; exit "$(cat "$STUB/runs.exit")" ;;
  *"/check-suites/"*"/check-runs?"*) cat "$STUB/check-runs.json" ;;
  *) exit 99 ;;
esac
`;

interface Run {
  readonly id: number;
  readonly head_sha: string;
  readonly event: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly created_at: string;
  readonly check_suite_id: number;
}

interface CheckRun {
  readonly name: string;
  readonly head_sha: string;
  readonly status: string;
  readonly conclusion: string | null;
}

const run = (overrides: Partial<Run> = {}): Run => ({
  id: 1,
  head_sha: SHA,
  event: 'push',
  status: 'completed',
  conclusion: 'success',
  created_at: '2026-12-19T09:00:00Z',
  check_suite_id: 11,
  ...overrides,
});

const passed = (name: string): CheckRun => ({
  name,
  head_sha: SHA,
  status: 'completed',
  conclusion: 'success',
});

const GREEN = CI_JOBS.map(passed);

describe('scripts/release-gate.mjs: releases only a commit CI passed on, every job by name', () => {
  let stub: string;

  beforeEach(() => {
    stub = mkdtempSync(join(tmpdir(), 'release-gate-stub-'));
    writeFileSync(join(stub, 'gh'), STUB_GH);
    chmodSync(join(stub, 'gh'), 0o755);
  });

  afterEach(() => {
    rmSync(stub, { recursive: true, force: true });
  });

  const gate = (
    scenario: { runs?: Run[]; checkRuns?: CheckRun[]; runsExit?: number },
    sha: string = SHA,
  ) => {
    writeFileSync(join(stub, 'runs.json'), JSON.stringify({ workflow_runs: scenario.runs ?? [] }));
    writeFileSync(join(stub, 'runs.exit'), String(scenario.runsExit ?? 0));
    writeFileSync(
      join(stub, 'check-runs.json'),
      JSON.stringify({ check_runs: scenario.checkRuns ?? [] }),
    );
    const result = spawnSync('node', [SCRIPT, sha], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${stub}:${process.env.PATH}`,
        STUB: stub,
        GITHUB_REPOSITORY: 'owner/repo',
      },
    });
    const log = join(stub, 'gh-calls');
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
    return { status: result.status, out: result.stdout, err: result.stderr, calls };
  };

  it('passes a finished push run on the commit with every CI job a success', () => {
    const result = gate({ runs: [run()], checkRuns: GREEN });
    expect(result.status).toBe(0);
    expect(result.out).toContain(`every one of ${CI_JOBS.length} jobs succeeded`);
    // It asked for this commit's CI runs, and for that run's own check suite.
    expect(result.calls[0]).toContain(
      `repos/owner/repo/actions/workflows/ci.yml/runs?head_sha=${SHA}`,
    );
    expect(result.calls[1]).toContain('repos/owner/repo/check-suites/11/check-runs?filter=latest');
  });

  it('passes a manual run on the commit, which checks out the commit itself', () => {
    expect(gate({ runs: [run({ event: 'workflow_dispatch' })], checkRuns: GREEN }).status).toBe(0);
  });

  it.each(CI_JOBS)('refuses when "%s" has no check run at all: missing is never a pass', (name) => {
    const result = gate({
      runs: [run()],
      checkRuns: GREEN.filter((check) => check.name !== name),
    });
    expect(result.status).toBe(1);
    expect(result.err).toContain(`missing: "${name}" has no check run`);
    expect(result.out).toContain(`${name}: MISSING`);
  });

  it('refuses when the run has no check runs at all', () => {
    const result = gate({ runs: [run()], checkRuns: [] });
    expect(result.status).toBe(1);
    for (const name of CI_JOBS) {
      expect(result.err).toContain(`missing: "${name}"`);
    }
  });

  it('refuses a commit CI never ran on', () => {
    const result = gate({ runs: [] });
    expect(result.status).toBe(1);
    expect(result.err).toContain(`CI never ran on ${SHA} as a push or a manual run.`);
    // Nothing to read the checks of.
    expect(result.calls).toHaveLength(1);
  });

  it('refuses a pull request’s head, whose run tested a merge with main, not the commit', () => {
    const result = gate({ runs: [run({ event: 'pull_request' })], checkRuns: GREEN });
    expect(result.status).toBe(1);
    expect(result.err).toContain('(only as: pull_request)');
  });

  it('ignores runs on other commits that the API returned', () => {
    const result = gate({ runs: [run({ head_sha: OTHER })], checkRuns: GREEN });
    expect(result.status).toBe(1);
    expect(result.err).toContain(`CI never ran on ${SHA}`);
  });

  it('refuses a run still in progress, and does not wait for it', () => {
    const result = gate({
      runs: [run({ status: 'in_progress', conclusion: null })],
      checkRuns: [
        ...GREEN.filter((check) => check.name !== 'Tests'),
        { ...passed('Tests'), status: 'in_progress', conclusion: null },
      ],
    });
    expect(result.status).toBe(1);
    expect(result.err).toContain('is in_progress, not finished');
    expect(result.err).toContain('pending: "Tests" is in_progress');
  });

  it.each(['failure', 'cancelled', 'skipped', 'timed_out', 'neutral', 'action_required'])(
    'refuses a job that concluded %s',
    (conclusion) => {
      const result = gate({
        runs: [run({ conclusion: conclusion === 'skipped' ? 'success' : conclusion })],
        checkRuns: [
          ...GREEN.filter((check) => check.name !== 'Tests'),
          { ...passed('Tests'), conclusion },
        ],
      });
      expect(result.status).toBe(1);
      expect(result.err).toContain(`failed: "Tests" concluded ${conclusion}`);
    },
  );

  it('refuses a run that concluded other than success, whatever its jobs say', () => {
    const result = gate({ runs: [run({ conclusion: 'failure' })], checkRuns: GREEN });
    expect(result.status).toBe(1);
    expect(result.err).toContain('concluded failure');
  });

  it('refuses a check run on another commit', () => {
    const result = gate({
      runs: [run()],
      checkRuns: [
        ...GREEN.filter((check) => check.name !== 'Tests'),
        { ...passed('Tests'), head_sha: OTHER },
      ],
    });
    expect(result.status).toBe(1);
    expect(result.err).toContain(`"Tests" ran on ${OTHER}, not ${SHA}`);
  });

  it('lets the latest run on the commit decide: an earlier success does not outvote it', () => {
    const result = gate({
      runs: [
        run({ id: 1, created_at: '2026-12-19T09:00:00Z', check_suite_id: 11 }),
        run({
          id: 2,
          created_at: '2026-12-19T10:00:00Z',
          check_suite_id: 22,
          conclusion: 'failure',
        }),
      ],
      checkRuns: GREEN,
    });
    expect(result.status).toBe(1);
    expect(result.calls[1]).toContain('check-suites/22/');
  });

  it('refuses when GitHub cannot be asked', () => {
    const result = gate({ runsExit: 1 });
    expect(result.status).toBe(1);
    expect(result.err).toContain('release-gate:');
  });

  it.each(['', 'abc123', 'A'.repeat(40), `${SHA}0`])(
    'refuses anything but a full commit sha (%j)',
    (sha) => {
      const result = gate({ runs: [run()], checkRuns: GREEN }, sha);
      expect(result.status).toBe(1);
      expect(result.calls).toHaveLength(0);
    },
  );
});

/**
 * The gate protects nothing unless the release job runs it first. Read from
 * the workflow, so moving a step below an install or a publish fails here.
 */
describe('the release workflow runs the gate before anything is installed or published', () => {
  const workflow = readFileSync(
    resolve(__dirname, '../../../../.github/workflows/release.yml'),
    'utf8',
  );
  const at = (text: string): number => {
    const index = workflow.indexOf(text);
    expect(index, text).toBeGreaterThan(-1);
    return index;
  };

  it('checks CI on the tagged commit right after the checkout, before every other step', () => {
    const gate = at('node scripts/release-gate.mjs "$(git rev-parse \'HEAD^{commit}\')"');
    expect(at('uses: actions/checkout@')).toBeLessThan(gate);
    for (const later of [
      'uses: pnpm/action-setup@',
      'uses: actions/setup-node@',
      'pnpm install --frozen-lockfile',
      'pnpm build',
      'pnpm docs:api',
      'npm pack',
      'npm publish',
      'gh release create',
    ]) {
      expect(gate, later).toBeLessThan(at(later));
    }
  });

  it('may read CI’s runs and check runs, which the gate asks GitHub for', () => {
    expect(workflow).toMatch(/^ {2}actions: read\b/m);
    expect(workflow).toMatch(/^ {2}checks: read\b/m);
  });

  it('runs no test suite of its own: CI ran it on this commit, and the gate proved that', () => {
    expect(workflow).not.toMatch(/pnpm (test|verify)\b/);
  });
});
