import { resolve } from 'node:path';
import { Linter, type Rule } from 'eslint';
import tseslint from 'typescript-eslint';

/**
 * ORG-006, ADR-0008: the lint rule that makes the bypass around
 * `TenantScopedRepository` unreachable. Proven on code, both ways: every
 * route to an organization-owned table outside the repository is refused,
 * and the sanctioned uses are not.
 */
const RULE = resolve(__dirname, '../../../../eslint-rules/tenant-scoped-access.mjs');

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
    ['the table’s own declaration', '@Entity({ name: "branches" }) class BranchRow {}'],
    ['raw SQL on other tables', 'manager.query("SELECT status FROM users WHERE id = $1", []);'],
  ])('allows %s', (_name, code) => {
    expect(problems(IMPORTS + code)).toEqual([]);
  });
});
