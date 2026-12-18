import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * `scripts/merge-pr.mjs`, run against a stub `gh` and a stub `git` that only
 * record what they were asked. On 2026-12-17 a merge helper deleted #70's
 * branch after GitHub refused the merge as CONFLICTING, which closed the pull
 * request. The script must merge only green and mergeable, delete nothing
 * itself, and leave deletion to `gh pr merge --delete-branch`.
 */
const SCRIPT = resolve(__dirname, '../../../../scripts/merge-pr.mjs');

const STUB_GH = `#!/bin/bash
printf '%s\\n' "$*" >> "$STUB/gh-calls"
case "$1 $2" in
  "repo view") echo '{"nameWithOwner":"owner/repo"}' ;;
  "pr view")
    if [[ "$*" == *mergeCommit* ]]; then cat "$STUB/after.json"; else cat "$STUB/view.json"; fi ;;
  "pr checks") cat "$STUB/checks.json"; exit "$(cat "$STUB/checks.exit")" ;;
  "pr merge")
    args=("$@")
    for i in "\${!args[@]}"; do
      if [ "\${args[$i]}" = --body-file ]; then cp "\${args[$((i + 1))]}" "$STUB/body.md"; fi
    done
    exit "$(cat "$STUB/merge.exit")" ;;
  *) exit 99 ;;
esac
`;

const STUB_GIT = `#!/bin/bash
printf '%s\\n' "$*" >> "$STUB/git-calls"
exit 1
`;

interface Scenario {
  readonly mergeable?: string;
  readonly checks?: ReadonlyArray<{ name: string; bucket: string }>;
  readonly checksExit?: number;
  readonly mergeExit?: number;
  readonly after?: 'MERGED' | 'OPEN';
}

const CI_JOBS = [
  'Format, lint and types',
  'Tests',
  'Search latency at catalogue scale',
  'API contract is current',
  'Security checks',
];

const GREEN = [
  ...CI_JOBS.map((name) => ({ name, bucket: 'pass' })),
  { name: 'Preview', bucket: 'skipping' },
];

describe('scripts/merge-pr.mjs: merges green and mergeable, and never deletes a branch itself', () => {
  let stub: string;

  beforeEach(() => {
    stub = mkdtempSync(join(tmpdir(), 'merge-pr-stub-'));
    writeFileSync(join(stub, 'gh'), STUB_GH);
    writeFileSync(join(stub, 'git'), STUB_GIT);
    chmodSync(join(stub, 'gh'), 0o755);
    chmodSync(join(stub, 'git'), 0o755);
  });

  afterEach(() => {
    rmSync(stub, { recursive: true, force: true });
  });

  const run = (scenario: Scenario, ...extra: string[]) => {
    writeFileSync(
      join(stub, 'view.json'),
      JSON.stringify({
        state: 'OPEN',
        mergeable: scenario.mergeable ?? 'MERGEABLE',
        headRefOid: 'abc123',
        title: 'fix(seed): a stay moves',
        commits: [
          {
            messageHeadline: 'fix(seed): a stay moves',
            messageBody: 'Why it moves.\n\nBOOK-044\n\nCo-Authored-By: Someone <a@example.com>',
          },
          {
            messageHeadline: 'docs(operations): say so',
            messageBody: 'The note.\n\nCo-Authored-By: Someone <a@example.com>',
          },
        ],
      }),
    );
    writeFileSync(join(stub, 'checks.json'), JSON.stringify(scenario.checks ?? GREEN));
    writeFileSync(join(stub, 'checks.exit'), String(scenario.checksExit ?? 0));
    writeFileSync(join(stub, 'merge.exit'), String(scenario.mergeExit ?? 0));
    writeFileSync(
      join(stub, 'after.json'),
      JSON.stringify({ state: scenario.after ?? 'MERGED', mergeCommit: { oid: 'def456' } }),
    );
    const result = spawnSync(process.execPath, [SCRIPT, '74', ...extra], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${stub}:${process.env.PATH ?? ''}`, STUB: stub },
    });
    const calls = (name: string) =>
      existsSync(join(stub, name)) ? readFileSync(join(stub, name), 'utf8').trim().split('\n') : [];
    const merges = calls('gh-calls').filter((call) => call.startsWith('pr merge'));
    return { ...result, merges, gitCalls: calls('git-calls') };
  };

  it('merges a green, mergeable pull request once, deleting its branch only through gh', () => {
    const result = run({});

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('#74 merged as def456');
    expect(result.merges).toHaveLength(1);
    const merge = result.merges[0]!;
    expect(merge).toMatch(/^pr merge 74 --repo owner\/repo --squash --delete-branch /);
    expect(merge).toContain('--match-head-commit abc123');
    expect(merge).toContain('--subject fix(seed): a stay moves (#74)');
    expect(merge).not.toContain('--admin');
    expect(result.gitCalls).toEqual([]);
  });

  it('writes each commit body, and the trailers once, as the squash body', () => {
    run({});

    expect(readFileSync(join(stub, 'body.md'), 'utf8')).toBe(
      'Why it moves.\n\nBOOK-044\n\ndocs(operations): say so\n\nThe note.\n\n' +
        'Co-Authored-By: Someone <a@example.com>\n',
    );
  });

  it('uses a body file when given one', () => {
    const file = join(stub, 'given.md');
    writeFileSync(file, 'The body I wrote.\n');

    expect(run({}, '--body-file', file).status).toBe(0);
    expect(readFileSync(join(stub, 'body.md'), 'utf8')).toBe('The body I wrote.\n');
  });

  it.each([['CONFLICTING'], ['UNKNOWN_STATE']])(
    'stops when GitHub calls it %s: no merge, and no branch deleted',
    (mergeable) => {
      const result = run({ mergeable });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`GitHub calls #74 ${mergeable}`);
      expect(result.stderr).toContain('no branch was deleted');
      expect(result.merges).toEqual([]);
      expect(result.gitCalls).toEqual([]);
    },
  );

  it.each([
    ['a failing check', [...GREEN, { name: 'Search latency', bucket: 'fail' }], 1],
    ['a pending check', [...GREEN, { name: 'Tests (2)', bucket: 'pending' }], 8],
    ['a cancelled check', [{ name: 'Tests', bucket: 'cancel' }], 1],
    ['no checks at all', [], 0],
    ['green, but no check yet for the tests', GREEN.filter((check) => check.name !== 'Tests'), 0],
    [
      'green, but no check yet for the contract',
      GREEN.filter((check) => check.name !== 'API contract is current'),
      0,
    ],
  ])('stops on %s', (_label, checks, checksExit) => {
    const result = run({ checks, checksExit });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('no branch was deleted');
    expect(result.merges).toEqual([]);
    expect(result.gitCalls).toEqual([]);
  });

  it('requires a check for every job in the CI workflow, by the name it reports', async () => {
    const { requiredChecks } = (await import(SCRIPT)) as {
      requiredChecks: (workflow: string) => string[];
    };
    const workflow = readFileSync(
      resolve(__dirname, '../../../../.github/workflows/ci.yml'),
      'utf8',
    );

    expect(requiredChecks(workflow)).toEqual(CI_JOBS);
    expect(
      requiredChecks('on: push\njobs:\n  build:\n    runs-on: x\n  lint:\n    name: "Lint"\n'),
    ).toEqual(['build', 'Lint']);
  });

  it('names the missing check when it stops', () => {
    const result = run({ checks: GREEN.filter((check) => check.name !== 'Tests') });

    expect(result.stderr).toContain('has no check for Tests yet');
  });

  it('says nothing was merged when GitHub refuses the merge, and deletes nothing', () => {
    const result = run({ mergeExit: 1, after: 'OPEN' });

    expect(result.status).toBe(1);
    expect(result.merges).toHaveLength(1);
    expect(result.stderr).toContain('Nothing was merged and no branch was deleted');
    expect(result.gitCalls).toEqual([]);
  });

  it('says it merged when gh fails after GitHub merged, and still deletes nothing itself', () => {
    const result = run({ mergeExit: 1, after: 'MERGED' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('#74 merged as def456, but gh then failed');
    expect(result.stderr).toContain('do not delete it from a script');
    expect(result.gitCalls).toEqual([]);
  });
});
