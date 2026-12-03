import {
  AssuranceLevel,
  AuthenticationMethod,
  OrganizationRole,
  PlatformRole,
  UserStatus,
} from '@officialjwise/property-booking-contracts';
import { Brackets, Column, DataSource, Entity, PrimaryColumn } from 'typeorm';
import { buildDataSourceOptions } from '../../src/infrastructure/database/data-source';
import { OrganizationScope } from '../../src/modules/authorization/domain/organization-scope';
import { userSubject } from '../../src/modules/authorization/domain/subject';
import { TenantScopedRepository } from '../../src/modules/authorization/infrastructure/tenant-scoped-repository';

/**
 * ORG-006: organization scoping applied in the data access layer, so a query
 * cannot accidentally span tenants.
 *
 * Organization-owned tables arrive in phase 2, so this proves the mechanism
 * against a fixture table the test creates and drops itself. Phase 2 repeats
 * the proof against its real tables.
 */
@Entity({ name: 'tenancy_fixture' })
class TenancyFixture {
  @PrimaryColumn({ type: 'text' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'text' })
  label!: string;
}

const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ORG_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function memberOf(...organizations: string[]) {
  return userSubject({
    userId: '11111111-1111-4111-8111-111111111111',
    sessionId: '44444444-4444-4444-8444-444444444444',
    userStatus: UserStatus.Active,
    assignedPlatformRoles: [],
    memberships: organizations.map((organizationId) => ({
      organizationId,
      role: OrganizationRole.Agent,
    })),
    authentication: {
      assuranceLevel: AssuranceLevel.SingleFactor,
      methods: [AuthenticationMethod.Password],
      authenticatedAt: new Date(),
      stepUpAt: null,
    },
  });
}

describe('tenant scoping in the data access layer (ORG-006)', () => {
  let dataSource: DataSource;
  const repository = new TenantScopedRepository(TenancyFixture);

  beforeAll(async () => {
    const options = buildDataSourceOptions();
    dataSource = new DataSource({ ...options, entities: [TenancyFixture], migrations: [] });
    await dataSource.initialize();
    await dataSource.query(`DROP TABLE IF EXISTS tenancy_fixture`);
    await dataSource.query(
      `CREATE TABLE tenancy_fixture (id text PRIMARY KEY, organization_id uuid NOT NULL, label text NOT NULL)`,
    );
  });

  beforeEach(async () => {
    await dataSource.query(`TRUNCATE tenancy_fixture`);
    await dataSource.query(
      `INSERT INTO tenancy_fixture (id, organization_id, label) VALUES
         ('a1', $1, 'shared'), ('a2', $1, 'only-a'),
         ('b1', $2, 'shared'), ('b2', $2, 'only-b'),
         ('c1', $3, 'shared')`,
      [ORG_A, ORG_B, ORG_C],
    );
  });

  afterAll(async () => {
    await dataSource.query(`DROP TABLE IF EXISTS tenancy_fixture`);
    await dataSource.destroy();
  });

  const ids = (rows: TenancyFixture[]) => rows.map((row) => row.id).sort();

  it('returns only in-scope rows for a query with no organization filter at all', async () => {
    const scope = OrganizationScope.ofSubject(memberOf(ORG_A));

    expect(ids(await repository.find(dataSource.manager, scope))).toEqual(['a1', 'a2']);
  });

  it('keeps every branch of an OR inside the scope', async () => {
    const scope = OrganizationScope.ofSubject(memberOf(ORG_A));

    const rows = await repository.find(dataSource.manager, scope, {
      where: [{ label: 'shared' }, { label: 'only-b' }],
    });

    // 'only-b' exists, in another tenant, and must not come back.
    expect(ids(rows)).toEqual(['a1']);
  });

  it('spans exactly the organizations the subject belongs to', async () => {
    const scope = OrganizationScope.ofSubject(memberOf(ORG_A, ORG_B));

    expect(
      ids(await repository.find(dataSource.manager, scope, { where: { label: 'shared' } })),
    ).toEqual(['a1', 'b1']);
  });

  it('matches nothing for an empty scope, rather than everything', async () => {
    const none = OrganizationScope.ofSubject(memberOf());

    expect(await repository.find(dataSource.manager, none)).toEqual([]);
    expect(await repository.count(dataSource.manager, none)).toBe(0);
    expect(await repository.findOne(dataSource.manager, none, { id: 'a1' })).toBeNull();
    expect(await repository.createQueryBuilder(dataSource.manager, none, 'row').getMany()).toEqual(
      [],
    );
  });

  it('treats an empty OR as matching nothing, not as no filter', async () => {
    const scope = OrganizationScope.ofSubject(memberOf(ORG_A));

    expect(await repository.find(dataSource.manager, scope, { where: [] })).toEqual([]);
  });

  it('refuses a filter on the organization column, so narrowing goes through the scope', async () => {
    const scope = OrganizationScope.ofSubject(memberOf(ORG_A));

    await expect(
      repository.find(dataSource.manager, scope, { where: { organizationId: ORG_B } }),
    ).rejects.toThrow(/narrowTo/);
    expect(ids(await repository.find(dataSource.manager, scope.narrowTo(ORG_B)))).toEqual([]);
    expect(ids(await repository.find(dataSource.manager, scope.narrowTo(ORG_A)))).toEqual([
      'a1',
      'a2',
    ]);
  });

  it('cannot update another tenant’s row', async () => {
    const scope = OrganizationScope.ofSubject(memberOf(ORG_A));

    expect(
      await repository.update(dataSource.manager, scope, { id: 'b1' }, { label: 'tampered' }),
    ).toBe(0);
    expect(
      await repository.update(dataSource.manager, scope, { id: 'a1' }, { label: 'renamed' }),
    ).toBe(1);

    const b1 = await dataSource.getRepository(TenancyFixture).findOneByOrFail({ id: 'b1' });
    expect(b1.label).toBe('shared');
  });

  it('creates rows only for organizations in the scope, and a batch with one outside creates none', async () => {
    const scope = OrganizationScope.ofSubject(memberOf(ORG_A));

    await expect(
      repository.insert(dataSource.manager, scope, { id: 'b3', organizationId: ORG_B, label: 'x' }),
    ).rejects.toThrow(/inside the scope/);
    await expect(
      repository.insertMany(dataSource.manager, scope, [
        { id: 'a3', organizationId: ORG_A, label: 'mine' },
        { id: 'b3', organizationId: ORG_B, label: 'theirs' },
      ]),
    ).rejects.toThrow(/inside the scope/);
    expect(await dataSource.getRepository(TenancyFixture).countBy({ id: 'a3' })).toBe(0);

    await repository.insertMany(dataSource.manager, scope, [
      { id: 'a3', organizationId: ORG_A, label: 'mine' },
      { id: 'a4', organizationId: ORG_A, label: 'mine' },
    ]);
    expect(
      ids(await repository.find(dataSource.manager, scope, { where: { label: 'mine' } })),
    ).toEqual(['a3', 'a4']);
  });

  it('refuses to move a row between organizations through an update', async () => {
    const scope = OrganizationScope.ofSubject(memberOf(ORG_A, ORG_B));

    await expect(
      repository.update(dataSource.manager, scope, { id: 'a1' }, { organizationId: ORG_B }),
    ).rejects.toThrow(/organizations/);
  });

  describe('query builder', () => {
    it('is pre-filtered, and andWhere narrows within the scope', async () => {
      const scope = OrganizationScope.ofSubject(memberOf(ORG_A));

      const rows = await repository
        .createQueryBuilder(dataSource.manager, scope, 'row')
        .andWhere('row.label = :label', { label: 'shared' })
        .getMany();

      expect(ids(rows)).toEqual(['a1']);
    });

    it('expresses OR safely inside Brackets', async () => {
      const scope = OrganizationScope.ofSubject(memberOf(ORG_A));

      const rows = await repository
        .createQueryBuilder(dataSource.manager, scope, 'row')
        .andWhere(
          new Brackets((query) => {
            query
              .where('row.label = :a', { a: 'shared' })
              .orWhere('row.label = :b', { b: 'only-b' });
          }),
        )
        .getMany();

      expect(ids(rows)).toEqual(['a1']);
    });

    it.each(['where', 'orWhere'] as const)(
      'refuses %s(), which would replace or escape the tenant predicate',
      (method) => {
        const builder = repository.createQueryBuilder(
          dataSource.manager,
          OrganizationScope.ofSubject(memberOf(ORG_A)),
          'row',
        );

        expect(() => builder[method]('row.label = :label', { label: 'only-b' })).toThrow(
          /organization scope/,
        );
      },
    );

    it('keeps the scope through counting and pagination helpers', async () => {
      const scope = OrganizationScope.ofSubject(memberOf(ORG_B));
      const builder = repository
        .createQueryBuilder(dataSource.manager, scope, 'row')
        .orderBy('row.id');

      const [rows, count] = await builder.getManyAndCount();

      expect(count).toBe(2);
      expect(ids(rows)).toEqual(['b1', 'b2']);
    });
  });

  it('spans tenants only for an explicit platform-wide scope', async () => {
    const moderator = userSubject({
      ...memberOf(),
      assignedPlatformRoles: [PlatformRole.Moderator],
      authentication: {
        assuranceLevel: AssuranceLevel.MultiFactor,
        methods: [AuthenticationMethod.Password, AuthenticationMethod.Totp],
        authenticatedAt: new Date(),
        stepUpAt: null,
      },
    });
    const wide = OrganizationScope.platformWide(moderator, [PlatformRole.Moderator]);

    expect(
      ids(await repository.find(dataSource.manager, wide, { where: { label: 'shared' } })),
    ).toEqual(['a1', 'b1', 'c1']);
  });
});
