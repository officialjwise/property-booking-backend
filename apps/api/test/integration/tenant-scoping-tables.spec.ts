import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  OrganizationNoticeKind,
  OrganizationRole,
  OrganizationType,
  OwnerKind,
  PlatformRole,
  VerificationOutcome,
  VerificationSubjectType,
  asIsoDate,
} from '@officialjwise/property-booking-contracts';
import type { ObjectLiteral } from 'typeorm';
import { OrganizationScope } from '../../src/modules/authorization/domain/organization-scope';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import type { TenantScopedRepository } from '../../src/modules/authorization/infrastructure/tenant-scoped-repository';
import { CreateBranchUseCase } from '../../src/modules/organizations/application/branches/branch.use-cases';
import { InviteMemberUseCase } from '../../src/modules/organizations/application/invitations/invitation.use-cases';
import { OrganizationNoticeWriter } from '../../src/modules/organizations/application/notices/organization-notices';
import { PutAgentProfileUseCase } from '../../src/modules/organizations/application/profiles/put-agent-profile.use-case';
import { OrganizationTables } from '../../src/modules/organizations/infrastructure/organization-tables';
import {
  ClaimVerificationCaseUseCase,
  DecideVerificationCaseUseCase,
} from '../../src/modules/verification/application/review.use-cases';
import { VerificationTables } from '../../src/modules/verification/infrastructure/verification-tables';
import { truncateAll } from '../database-harness';
import { submittedCase } from '../support/verification-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { addMember, createOrganization, person, staffPerson } from '../support/organization-flows';

interface OwnershipList {
  readonly entities: ReadonlyArray<{ entity: string; table: string; scopedBy: readonly string[] }>;
  readonly notOrganizationOwned: Readonly<Record<string, string>>;
}

const OWNERSHIP = JSON.parse(
  readFileSync(
    resolve(__dirname, '../../../../eslint-rules/organization-owned-entities.json'),
    'utf8',
  ),
) as OwnershipList;

/**
 * ORG-006 and ADR-0008, proven on the real organization-owned tables rather
 * than only on the fixture in tenant-scoping.spec.ts: through every table's
 * `TenantScopedRepository`, a query with no organization filter of its own
 * still returns only the caller's rows, a write cannot reach another tenant's
 * row, and the list the lint rule enforces matches the schema exactly.
 */
describe('tenant scoping on the real organization-owned tables (ORG-006, ADR-0008)', () => {
  let harness: ApplicationHarness;
  let agency: string;
  let owner: string;
  let other: string;
  let member: UserSubject;
  let staff: UserSubject;

  /** Every organization-owned table, with the column its rows belong to an organization by. */
  const TABLES: ReadonlyArray<{
    readonly table: string;
    readonly repository: TenantScopedRepository<ObjectLiteral>;
    readonly ownerOf: (row: ObjectLiteral) => string;
    /** A change that would land if the row were reachable. */
    readonly touch: Record<string, unknown>;
    /** Set when the row's key is its organization column itself. */
    readonly keyIsOrganization?: string;
  }> = [
    {
      table: 'organizations',
      repository: OrganizationTables.organizations,
      ownerOf: (row) => row.id as string,
      touch: { displayName: 'Tampered' },
      keyIsOrganization: 'id',
    },
    {
      table: 'owner_profiles',
      repository: OrganizationTables.ownerProfiles,
      ownerOf: byOrganization,
      touch: { ownerKind: 'individual' },
      keyIsOrganization: 'organizationId',
    },
    {
      table: 'organization_invitations',
      repository: OrganizationTables.invitations,
      ownerOf: byOrganization,
      touch: { role: 'org_administrator' },
    },
    {
      table: 'organization_memberships',
      repository: OrganizationTables.memberships,
      ownerOf: byOrganization,
      touch: { role: 'org_read_only' },
    },
    {
      table: 'agent_profiles',
      repository: OrganizationTables.agentProfiles,
      ownerOf: byOrganization,
      touch: { licenceClass: 'tampered' },
    },
    {
      table: 'branches',
      repository: OrganizationTables.branches,
      ownerOf: byOrganization,
      touch: { name: 'Tampered' },
    },
    {
      table: 'organization_notices',
      repository: OrganizationTables.notices,
      ownerOf: byOrganization,
      touch: { reason: 'Tampered' },
    },
    {
      table: 'verification_cases',
      repository: VerificationTables.cases,
      ownerOf: byOrganization,
      touch: { decisionReason: 'Tampered' },
    },
    {
      table: 'verification_case_transitions',
      repository: VerificationTables.transitions,
      ownerOf: byOrganization,
      touch: { reason: 'Tampered' },
    },
    {
      table: 'verification_decisions',
      repository: VerificationTables.decisions,
      ownerOf: byOrganization,
      touch: { reason: 'Tampered' },
    },
    {
      table: 'verification_evidence',
      repository: VerificationTables.evidence,
      ownerOf: byOrganization,
      touch: { kind: 'other' },
    },
    {
      table: 'verification_prechecks',
      repository: VerificationTables.prechecks,
      ownerOf: byOrganization,
      touch: { detail: 'Tampered' },
    },
  ];

  function byOrganization(row: ObjectLiteral): string {
    return row.organizationId as string;
  }

  beforeAll(async () => {
    harness = await bootApplication();
    await truncateAll(harness.dataSource);

    // Three organizations with a row in every table: the owner the caller
    // belongs to, and an agency and another owner the caller has nothing to
    // do with. Owners, because only an owner has an owner profile.
    const agencyFounder = await person(harness, 'agency@example.test');
    const ownerFounder = await person(harness, 'owner@example.test');
    const otherFounder = await person(harness, 'other@example.test');
    const caller = await person(harness, 'caller@example.test');
    agency = await createOrganization(harness, agencyFounder);
    owner = await createOrganization(harness, ownerFounder, {
      type: OrganizationType.Owner,
      ownerKind: OwnerKind.Individual,
      displayName: 'Mensah Family',
    });
    other = await createOrganization(harness, otherFounder, {
      type: OrganizationType.Owner,
      ownerKind: OwnerKind.Company,
      displayName: 'Osei Holdings',
    });
    const licence = {
      licenceNumber: 'REAC/B/2026/1',
      licenceClass: 'broker',
      issuingAuthority: 'Real Estate Agency Council',
      licenceExpiresOn: asIsoDate('2027-06-30'),
    };
    const officer = await staffPerson(harness, 'officer@example.test', [
      PlatformRole.VerificationOfficer,
    ]);
    for (const [administrator, organizationId] of [
      [agencyFounder, agency],
      [ownerFounder, owner],
      [otherFounder, other],
    ] as const) {
      const subject = await administrator.subject();
      await harness.moduleRef
        .get(CreateBranchUseCase)
        .execute(subject, organizationId, 'Head office');
      await harness.moduleRef.get(InviteMemberUseCase).execute(subject, organizationId, {
        email: `pending@${organizationId}.test`,
        role: OrganizationRole.ReadOnly,
      });
      const { profile } = await harness.moduleRef
        .get(PutAgentProfileUseCase)
        .execute(subject, organizationId, administrator.userId, licence);
      // A licence case, evidenced, submitted (a pre-check) and decided.
      const caseId = await submittedCase(
        harness,
        administrator,
        organizationId,
        VerificationSubjectType.AgencyLicence,
        profile.id,
      );
      await harness.moduleRef
        .get(ClaimVerificationCaseUseCase)
        .execute(await officer.subject(), caseId);
      await harness.moduleRef
        .get(DecideVerificationCaseUseCase)
        .execute(await officer.subject(), caseId, {
          outcome: VerificationOutcome.Rejected,
          reason: 'Scoping fixture',
        });
      await harness.dataSource.transaction((manager) =>
        harness.moduleRef.get(OrganizationNoticeWriter).record(manager, {
          organizationId,
          kind: OrganizationNoticeKind.OrganizationStatusChanged,
          reason: 'Scoping fixture',
          reference: { type: 'organization', id: organizationId },
          sourceEventId: crypto.randomUUID(),
        }),
      );
    }
    await addMember(harness, ownerFounder, owner, caller);
    member = await caller.subject();
    staff = await officer.subject();
  });

  afterAll(async () => {
    await harness.close();
  });

  const manager = () => harness.dataSource.manager;

  it('covers every table that carries an organization column, and the lint list matches the schema', async () => {
    const rows = await harness.dataSource.query<Array<{ table_name: string }>>(
      `SELECT DISTINCT table_name FROM information_schema.columns
        WHERE table_schema = 'public'
          AND (column_name = 'organization_id' OR column_name LIKE '%\\_organization\\_id' ESCAPE '\\')
       UNION SELECT 'organizations'`,
    );
    const withOrganizationColumn = rows.map((row) => row.table_name).sort();
    const listed = OWNERSHIP.entities.map((entry) => entry.table);
    const excused = Object.keys(OWNERSHIP.notOrganizationOwned);

    // A table with an organization column must be listed, or excused with a reason.
    expect(
      withOrganizationColumn.filter((table) => !listed.includes(table) && !excused.includes(table)),
    ).toEqual([]);
    // Everything listed exists, and is proven below.
    expect(listed.filter((table) => !withOrganizationColumn.includes(table))).toEqual([]);
    expect(TABLES.map((entry) => entry.table).sort()).toEqual([...listed].sort());
  });

  describe.each(TABLES)('$table', ({ repository, ownerOf, touch, keyIsOrganization }) => {
    it('returns only the caller’s organization’s rows to a query with no filter of its own', async () => {
      const rows = await repository.find(manager(), OrganizationScope.ofSubject(member));

      expect(rows.length).toBeGreaterThan(0);
      expect(new Set(rows.map(ownerOf))).toEqual(new Set([owner]));
    });

    it('keeps the scope through counting and the query builder, and refuses where() and orWhere()', async () => {
      const scope = OrganizationScope.ofSubject(member);
      const all = await repository.find(manager(), OrganizationScope.forSystem('scheduled-sweep'));
      const mine = all.filter((row) => ownerOf(row) === owner);

      expect(await repository.count(manager(), scope)).toBe(mine.length);
      const built = await repository.createQueryBuilder(manager(), scope, 'row').getMany();
      expect(built.map(ownerOf).every((id) => id === owner)).toBe(true);
      expect(built).toHaveLength(mine.length);
      const builder = repository.createQueryBuilder(manager(), scope, 'row');
      expect(() => builder.where('1 = 1')).toThrow(/organization scope/);
      expect(() => builder.orWhere('1 = 1')).toThrow(/organization scope/);
    });

    it('cannot change another organization’s row, and cannot create one there', async () => {
      const theirs = (
        await repository.find(manager(), OrganizationScope.forSystem('scheduled-sweep'))
      ).find((row) => ownerOf(row) === other)!;
      const scope = OrganizationScope.ofSubject(member);

      if (keyIsOrganization) {
        // The row's key is its organization: filtering on it is refused, so
        // the only way to it is a scope that contains it.
        await expect(
          repository.update(manager(), scope, { [keyIsOrganization]: ownerOf(theirs) }, touch),
        ).rejects.toThrow(/narrowTo/);
      } else {
        expect(await repository.update(manager(), scope, { id: theirs.id as string }, touch)).toBe(
          0,
        );
      }
      await expect(
        repository.insert(manager(), OrganizationScope.ofSubject(member), {
          ...theirs,
          id: crypto.randomUUID(),
        }),
      ).rejects.toThrow(/inside the scope/);
    });

    it('matches nothing for an empty scope, and everything only for an explicit wide one', async () => {
      expect(await repository.find(manager(), OrganizationScope.none())).toEqual([]);
      const wide = await repository.find(
        manager(),
        OrganizationScope.platformWide(staff, [PlatformRole.VerificationOfficer]),
      );
      expect(new Set(wide.map(ownerOf))).toEqual(
        new Set(wide.map(ownerOf).filter((id) => [agency, owner, other].includes(id))),
      );
      expect(wide.length).toBeGreaterThan(0);
    });
  });

  it('owner profiles exist only for owners, and an owner sees only its own', async () => {
    const mine = await OrganizationTables.ownerProfiles.find(
      manager(),
      OrganizationScope.ofSubject(member),
    );
    const agencies = await OrganizationTables.ownerProfiles.find(
      manager(),
      OrganizationScope.forSystem('scheduled-sweep').restrictTo([agency]),
    );

    expect(mine.map((profile) => profile.organizationId)).toEqual([owner]);
    expect(agencies).toEqual([]);
  });
});
