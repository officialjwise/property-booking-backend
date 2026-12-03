import { readFileSync, readdirSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { ESLint, Linter, type Rule } from 'eslint';
import tseslint from 'typescript-eslint';

/**
 * ORG-006, ADR-0008: the lint rule that makes the bypass around
 * `TenantScopedRepository` unreachable. Proven on code, both ways: every
 * route to an organization-owned table outside the repository is refused,
 * and the sanctioned uses are not. Then proven on the repository itself: no
 * directive in application code switches the rule off, and the configuration
 * leaves no application file without it, so no exception can be made.
 */
const ROOT = resolve(__dirname, '../../../..');
const SOURCE = resolve(ROOT, 'apps/api/src');
const RULE = resolve(ROOT, 'eslint-rules/tenant-scoped-access.mjs');
const RULE_ID = 'pmtp/tenant-scoped-access';

let linter: Linter;
let rule: Rule.RuleModule;

beforeAll(async () => {
  rule = ((await import(RULE)) as { default: Rule.RuleModule }).default;
  linter = new Linter({ configType: 'flat' });
});

function problems(code: string): string[] {
  return linter
    .verify(
      code,
      [
        {
          files: ['**/*.ts'],
          languageOptions: { parser: tseslint.parser },
          plugins: { pmtp: { rules: { 'tenant-scoped-access': rule } } },
          rules: { 'pmtp/tenant-scoped-access': 'error' },
        },
      ],
      { filename: 'apps/api/src/modules/example/example.ts' },
    )
    .map((message) => message.messageId ?? message.message);
}

const IMPORTS = `
  import { OrganizationEntity, OrganizationMembershipEntity, AgentProfileEntity, BranchEntity }
    from './organization.entities';
  declare const manager: any;
  declare const dataSource: any;
  declare const builder: any;
`;

describe('pmtp/tenant-scoped-access (ADR-0008)', () => {
  it.each([
    ['a TypeORM repository', 'manager.getRepository(OrganizationMembershipEntity);'],
    ['a repository from the data source', 'dataSource.getRepository(OrganizationEntity);'],
    ['an entity manager read', 'manager.find(AgentProfileEntity, {});'],
    ['an entity manager write', 'manager.update(BranchEntity, { id: "x" }, { name: "y" });'],
    ['a query builder over the entity', 'manager.createQueryBuilder(OrganizationEntity, "o");'],
    [
      'a join to the entity',
      'builder.innerJoin(OrganizationMembershipEntity, "m", "m.id = x.id");',
    ],
    ['an instance to save', 'manager.save(new BranchEntity());'],
    ['an alias that hides it', 'const Hidden = OrganizationEntity; manager.find(Hidden);'],
    [
      'repository injection',
      'class S { constructor(@InjectRepository(OrganizationEntity) readonly r: unknown) {} }',
    ],
    ['feature registration', 'TypeOrmModule.forFeature([OrganizationMembershipEntity]);'],
  ])('refuses %s', (_name, code) => {
    expect(problems(IMPORTS + code)).toContain('entity');
  });

  it.each([
    ['a repository named by table', 'dataSource.getRepository("organizations");'],
    ['a repository named by entity', 'manager.getRepository("AgentProfileEntity");'],
    [
      'a join named by table',
      'builder.leftJoin("organization_memberships", "m", "m.user_id = u.id");',
    ],
  ])('refuses %s', (_name, code) => {
    expect(problems(IMPORTS + code)).toContain('name');
  });

  it.each([
    ['a select', 'manager.query("SELECT * FROM organization_memberships WHERE user_id = $1", []);'],
    ['an update', "dataSource.query(`UPDATE organizations SET status = 'active'`);"],
    ['a quoted table', 'manager.query(\'DELETE FROM "agent_profiles"\');'],
  ])('refuses raw SQL: %s', (_name, code) => {
    expect(problems(IMPORTS + code)).toContain('sql');
  });

  it.each([
    ['created', 'const runner = dataSource.createQueryRunner();'],
    ['borrowed from a manager', 'const runner = manager.queryRunner;'],
  ])('refuses the query runner, %s', (_name, code) => {
    expect(problems(IMPORTS + code)).toContain('queryRunner');
  });

  it.each([
    [
      'the sanctioned repository',
      'const memberships = new TenantScopedRepository(OrganizationMembershipEntity);',
    ],
    [
      'a repository scoped by several columns',
      'const rows = new TenantScopedRepository(OrganizationEntity, ["id"]);',
    ],
    ['the entity as a type', 'let row: OrganizationEntity | null = null; void row;'],
    ['the entity in a generic', 'declare function f(r: Array<AgentProfileEntity>): void;'],
    [
      'the registry array',
      'export const ORGANIZATIONS_ENTITIES = [OrganizationEntity, BranchEntity] as const;',
    ],
    ['a re-export', 'export { OrganizationEntity };'],
    ['a route path that matches a table name', '@Controller("organizations") class C {}'],
    [
      'the listed entity declaring its table',
      '@Entity({ name: "content_flags" }) class ContentFlagEntity {}',
    ],
    ['raw SQL on other tables', 'manager.query("SELECT status FROM users WHERE id = $1", []);'],
  ])('allows %s', (_name, code) => {
    expect(problems(IMPORTS + code)).toEqual([]);
  });

  it.each([
    [
      'a renamed import',
      'import { OrganizationEntity as Org } from "./organization.entities"; manager.find(Org);',
    ],
    ['a renaming re-export', 'export { BranchEntity as Branch } from "./organization.entities";'],
    [
      'a renamed registry',
      'import { ORGANIZATIONS_ENTITIES as REGISTERED } from "./organization.entities"; void REGISTERED;',
    ],
    [
      'a namespace read',
      'import * as entities from "./organization.entities"; manager.find(entities.OrganizationEntity);',
    ],
    [
      'a read off a dynamically imported module',
      'async function f() { return manager.find((await import("./organization.entities")).BranchEntity); }',
    ],
    [
      'a renaming destructure',
      'async function f() { const { AgentProfileEntity: A } = await import("./organization.entities"); return manager.find(A); }',
    ],
  ])('refuses %s, which would hide the entity from the rule', (_name, code) => {
    expect(problems(IMPORTS + code)).toContain('renamed');
  });

  it.each([
    [
      'an entity read out of a registry',
      'import { ORGANIZATIONS_ENTITIES } from "./organization.entities"; manager.find(ORGANIZATIONS_ENTITIES[0]);',
    ],
    [
      'a registry searched',
      'import { ENTITIES } from "./entities"; manager.find(ENTITIES.find((e) => e.name === "x"));',
    ],
    [
      'a registry read off a namespace',
      'import * as modules from "./public"; manager.find(modules.MANDATES_ENTITIES[0]);',
    ],
  ])('refuses %s', (_name, code) => {
    expect(problems(IMPORTS + code)).toContain('registry');
  });

  it.each([
    ['a second entity over the table', '@Entity({ name: "branches" }) class BranchRow {}'],
    ['a second entity named for the table', '@Entity("organization_memberships") class Roster {}'],
    ['a second entity by default naming', '@Entity() class OrganizationMemberships {}'],
    ['a view named for the table', '@ViewEntity("agent_profiles") class AgentProfileView {}'],
    [
      'a join table over the table',
      'class Team { @JoinTable({ name: "organization_memberships" }) members!: unknown[]; }',
    ],
  ])('refuses %s', (_name, code) => {
    expect(problems(IMPORTS + code)).toContain('mapping');
  });

  it('refuses a view whose SQL reads the table', () => {
    expect(
      problems(
        IMPORTS + '@ViewEntity({ expression: "SELECT id FROM organizations" }) class Open {}',
      ),
    ).toContain('sql');
  });

  it.each([
    [
      'an entity named in a decorator',
      'class S { constructor(@InjectRepository("OrganizationEntity") readonly r: unknown) {} }',
    ],
    [
      'a repository token in a decorator',
      'class S { constructor(@Inject("BranchEntityRepository") readonly r: unknown) {} }',
    ],
    ['a repository token', 'const token = "MandateEntityRepository"; void token;'],
  ])('refuses %s', (_name, code) => {
    expect(problems(IMPORTS + code)).toContain('name');
  });

  it.each([
    [
      'registries spread into the entity list',
      'import { MANDATES_ENTITIES, ORGANIZATIONS_ENTITIES } from "./public"; export const ENTITIES = [...ORGANIZATIONS_ENTITIES, ...MANDATES_ENTITIES];',
    ],
    [
      'the entity list given to the data source',
      'import { ENTITIES } from "./entities"; export const options = { type: "postgres", entities: ENTITIES };',
    ],
    [
      'a registry registered for a feature',
      'import { IDENTITY_ENTITIES } from "./public"; TypeOrmModule.forFeature([...IDENTITY_ENTITIES]);',
    ],
    ['a registry re-exported', 'export { ORGANIZATIONS_ENTITIES } from "./organization.entities";'],
    [
      'a type-only renamed import',
      'import type { OrganizationEntity as OrganizationRow } from "./organization.entities"; let row: OrganizationRow | null = null; void row;',
    ],
    [
      'the sanctioned repository over a namespace read',
      'import * as entities from "./organization.entities"; const rows = new TenantScopedRepository(entities.BranchEntity);',
    ],
    ['a tag that matches a table name', '@ApiTags("organizations") class C {}'],
  ])('allows %s', (_name, code) => {
    expect(problems(IMPORTS + code)).toEqual([]);
  });
});

/** Every file the rule exists for: application code, not migrations or tests. */
function applicationFiles(): string[] {
  return readdirSync(SOURCE, { recursive: true, encoding: 'utf8' })
    .filter(
      (file) =>
        file.endsWith('.ts') &&
        !file.endsWith('.spec.ts') &&
        !file.split(/[\\/]/u).includes('migrations'),
    )
    .map((file) => resolve(SOURCE, file));
}

/**
 * Whether a comment would switch the rule off were ESLint to read it as a
 * directive: a disable that names the rule or names no rule at all, or inline
 * configuration that mentions it. A description after `--` names no rule.
 */
function switchesOff(comment: string): boolean {
  const text = (comment.trim().split(/\s-{2,}\s/u)[0] ?? '').trim();
  const disable = /^eslint-disable(?:-next-line|-line)?(?=\s|$)(.*)$/su.exec(text);
  if (disable) {
    const rules = (disable[1] ?? '')
      .split(',')
      .map((rule) => rule.trim())
      .filter((rule) => rule.length > 0);
    return rules.length === 0 || rules.includes(RULE_ID);
  }
  return /^eslint\s/u.test(text) && text.includes(RULE_ID);
}

function commentsIn(file: string): { line: number; value: string }[] {
  const found: { line: number; value: string }[] = [];
  const collect: Rule.RuleModule = {
    create: (context) => ({
      Program: () => {
        for (const comment of context.sourceCode.getAllComments()) {
          found.push({ line: comment.loc?.start.line ?? 0, value: comment.value });
        }
      },
    }),
  };
  linter.verify(
    readFileSync(file, 'utf8'),
    [
      {
        files: ['**/*.ts'],
        languageOptions: { parser: tseslint.parser },
        plugins: { scan: { rules: { comments: collect } } },
        rules: { 'scan/comments': 'error' },
      },
    ],
    { filename: relative(process.cwd(), file) },
  );
  return found;
}

/** The severity the repository's own configuration gives the rule for a file. */
function severityIn(config: unknown): unknown {
  if (typeof config !== 'object' || config === null) {
    return undefined;
  }
  const setting = (config as { rules?: Record<string, unknown> }).rules?.[RULE_ID];
  return Array.isArray(setting) ? (setting as unknown[])[0] : setting;
}

describe('no exception to pmtp/tenant-scoped-access can be made (ADR-0008)', () => {
  it.each([
    ['eslint-disable-next-line pmtp/tenant-scoped-access', true],
    [' eslint-disable-line pmtp/tenant-scoped-access -- because', true],
    ['eslint-disable pmtp/tenant-scoped-access', true],
    [' eslint-disable ', true],
    ['eslint-disable-next-line', true],
    ['eslint-disable-next-line @typescript-eslint/no-unused-vars, pmtp/tenant-scoped-access', true],
    ['eslint pmtp/tenant-scoped-access: off', true],
    ['eslint-disable-next-line @typescript-eslint/no-floating-promises -- logged instead', false],
    ['eslint-enable', false],
    ['A sentence that mentions eslint-disable in passing', false],
  ])('reads "%s" as switching the rule off: %s', (comment, expected) => {
    expect(switchesOff(comment)).toBe(expected);
  });

  it('finds no directive in application code that switches the rule off', () => {
    const offending: string[] = [];
    let read = 0;
    for (const file of applicationFiles()) {
      for (const comment of commentsIn(file)) {
        read += 1;
        if (switchesOff(comment.value)) {
          offending.push(`${relative(ROOT, file)}:${comment.line}`);
        }
      }
    }
    // The scan read the repository's real comments, so an empty list means something.
    expect(read).toBeGreaterThan(500);
    expect(offending).toEqual([]);
  }, 60_000);

  it('is on, as an error, for every application file: the configuration exempts none', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const files = applicationFiles();
    const severities = await Promise.all(
      files.map(async (file) => {
        const config: unknown = await eslint.calculateConfigForFile(file);
        return { file: relative(ROOT, file), severity: severityIn(config) };
      }),
    );
    expect(files).toContain(
      resolve(SOURCE, 'modules/organizations/infrastructure/organization-tables.ts'),
    );
    expect(severities.filter(({ severity }) => severity !== 2 && severity !== 'error')).toEqual([]);
  }, 60_000);
});
