import { randomUUID } from 'node:crypto';
import type { Type } from '@nestjs/common';
import {
  AuditAction,
  ErrorCode,
  InvitationStatus,
  LicenceStatus,
  OrganizationNoticeKind,
  OrganizationRole,
  OrganizationStatus,
  OrganizationType,
  OwnerKind,
  PlatformRole,
  asIsoDate,
} from '@officialjwise/property-booking-contracts';
import { AuditEventEntity } from '../../src/modules/audit/infrastructure/audit-event.entity';
import {
  CreateBranchUseCase,
  ListBranchesUseCase,
} from '../../src/modules/organizations/application/branches/branch.use-cases';
import {
  AcceptInvitationUseCase,
  InviteMemberUseCase,
  ListMyInvitationsUseCase,
  RevokeInvitationUseCase,
} from '../../src/modules/organizations/application/invitations/invitation.use-cases';
import {
  ChangeMembershipRoleUseCase,
  ListMembershipsUseCase,
  RemoveMembershipUseCase,
} from '../../src/modules/organizations/application/memberships/membership.use-cases';
import { ListOrganizationNoticesUseCase } from '../../src/modules/organizations/application/notices/organization-notices';
import { CreateOrganizationUseCase } from '../../src/modules/organizations/application/organizations/create-organization.use-case';
import {
  CloseOrganizationUseCase,
  OrganizationStatusChanger,
  ReinstateOrganizationUseCase,
  SuspendOrganizationUseCase,
} from '../../src/modules/organizations/application/organizations/organization-status-changer';
import { GetOrganizationUseCase } from '../../src/modules/organizations/application/organizations/read-organizations.use-cases';
import { PutAgentProfileUseCase } from '../../src/modules/organizations/application/profiles/put-agent-profile.use-case';
import { OrganizationTransition } from '../../src/modules/organizations/domain/organization-lifecycle';
import { OutboxEventEntity } from '../../src/modules/outbox/infrastructure/outbox-event.entity';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import {
  addMember,
  createOrganization,
  person,
  staffPerson,
  type Person,
} from '../support/organization-flows';

const REASON = 'Listings reported as fraudulent, case 2041.';
const LICENCE = {
  licenceNumber: 'REAC/B/2026/00412',
  licenceClass: 'broker',
  issuingAuthority: 'Real Estate Agency Council',
  licenceExpiresOn: asIsoDate('2027-06-30'),
} as const;

describe('organizations, memberships and staff roles (ORG-001 to ORG-015)', () => {
  let harness: ApplicationHarness;

  beforeAll(async () => {
    harness = await bootApplication();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.mail.clear();
    harness.clock.set('2026-06-01T09:00:00.000Z');
  });

  afterAll(async () => {
    await harness.close();
  });

  const use = <T>(type: Type<T>): T => harness.moduleRef.get(type);
  const membershipRow = async (organizationId: string, userId: string) =>
    (
      await harness.dataSource.query<Array<{ id: string; role: string; status: string }>>(
        `SELECT id, role, status FROM organization_memberships
          WHERE organization_id = $1 AND user_id = $2 ORDER BY joined_at DESC LIMIT 1`,
        [organizationId, userId],
      )
    )[0];
  const audits = (action: string) =>
    harness.dataSource.getRepository(AuditEventEntity).findBy({ action });

  async function agencyWithAdministrator() {
    const founder = await person(harness, 'founder@example.test');
    const organizationId = await createOrganization(harness, founder);
    return { founder, organizationId };
  }

  describe('organizations (ORG-001 to ORG-005)', () => {
    it('starts as a draft, with its creator as the only administrator, audited', async () => {
      const founder = await person(harness, 'founder@example.test');

      const record = await use(CreateOrganizationUseCase).execute(await founder.subject(), {
        type: OrganizationType.Agency,
        legalName: 'Accra Homes Limited',
        displayName: 'Accra Homes',
        countryCode: 'GH',
      });

      expect(record.organization.status).toBe(OrganizationStatus.Draft);
      expect(record.myRole).toBe(OrganizationRole.Administrator);
      expect(await membershipRow(record.organization.id, founder.userId)).toMatchObject({
        role: OrganizationRole.Administrator,
        status: 'active',
      });
      expect((await founder.subject()).memberships).toEqual([
        { organizationId: record.organization.id, role: OrganizationRole.Administrator },
      ]);
      expect(await audits(AuditAction.OrganizationCreated)).toHaveLength(1);
    });

    it('records what an owner organization is, and only for an owner', async () => {
      const founder = await person(harness, 'owner@example.test');
      const create = async (type: OrganizationType, ownerKind?: OwnerKind) =>
        use(CreateOrganizationUseCase).execute(await founder.subject(), {
          type,
          legalName: 'Mensah Family',
          displayName: 'Mensah Family',
          countryCode: 'GH',
          ...(ownerKind ? { ownerKind } : {}),
        });

      expect((await create(OrganizationType.Owner, OwnerKind.Individual)).ownerKind).toBe(
        OwnerKind.Individual,
      );
      await expect(create(OrganizationType.Owner)).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
      });
      await expect(create(OrganizationType.Agency, OwnerKind.Company)).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
      });
    });

    it('is read by its members and the staff who look after organizations, and is absent to anyone else', async () => {
      const { founder, organizationId } = await agencyWithAdministrator();
      const outsider = await person(harness, 'outsider@example.test');
      const officer = await staffPerson(harness, 'officer@example.test', [
        PlatformRole.VerificationOfficer,
      ]);
      const moderator = await staffPerson(harness, 'moderator@example.test', [
        PlatformRole.Moderator,
      ]);

      await expect(
        use(GetOrganizationUseCase).execute(await founder.subject(), organizationId),
      ).resolves.toMatchObject({ myRole: OrganizationRole.Administrator });
      await expect(
        use(GetOrganizationUseCase).execute(await officer.subject(), organizationId),
      ).resolves.toMatchObject({ myRole: null });
      for (const stranger of [outsider, moderator]) {
        await expect(
          use(GetOrganizationUseCase).execute(await stranger.subject(), organizationId),
        ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
      }
    });

    it('is suspended and reinstated by staff, audited, published, and the organization told why', async () => {
      const { founder, organizationId } = await agencyWithAdministrator();
      const support = await staffPerson(harness, 'support@example.test', [
        PlatformRole.SupportAgent,
      ]);
      await harness.dataSource.transaction((manager) =>
        use(OrganizationStatusChanger).applyBySystem(
          manager,
          organizationId,
          OrganizationTransition.Activate,
          'Legal existence verified.',
        ),
      );

      const change = await use(SuspendOrganizationUseCase).execute(
        await support.subject(),
        organizationId,
        REASON,
      );

      expect(change).toMatchObject({
        from: OrganizationStatus.Active,
        status: OrganizationStatus.Suspended,
      });
      const events = await harness.dataSource
        .getRepository(OutboxEventEntity)
        .findBy({ eventType: 'organization.status_changed' });
      expect(events.map((event) => event.payload)).toContainEqual(
        expect.objectContaining({
          organizationId,
          from: 'active',
          to: 'suspended',
          reason: REASON,
        }),
      );
      await harness.deliverOutbox();
      await harness.deliverOutbox(); // a second drain delivers nothing new
      const notices = await use(ListOrganizationNoticesUseCase).execute(
        await founder.subject(),
        organizationId,
        {},
      );
      const suspension = notices.items.filter((notice) => notice.reason === REASON);
      expect(suspension).toHaveLength(1);
      expect(suspension[0]).toMatchObject({
        kind: OrganizationNoticeKind.OrganizationStatusChanged,
        details: { from: 'active', to: 'suspended', leftActive: true },
      });

      await expect(
        use(ReinstateOrganizationUseCase).execute(await support.subject(), organizationId, REASON),
      ).resolves.toMatchObject({ status: OrganizationStatus.Active });
      expect(await audits(AuditAction.OrganizationStatusChanged)).toHaveLength(3);
    });

    it('refuses a transition the lifecycle does not allow (ORG-003)', async () => {
      const { organizationId } = await agencyWithAdministrator();
      const support = await staffPerson(harness, 'support@example.test', [
        PlatformRole.SupportAgent,
      ]);

      await expect(
        use(SuspendOrganizationUseCase).execute(await support.subject(), organizationId, REASON),
      ).rejects.toMatchObject({ code: ErrorCode.ORGANIZATION_STATE_INVALID });
      await expect(
        use(ReinstateOrganizationUseCase).execute(await support.subject(), organizationId, REASON),
      ).rejects.toMatchObject({ code: ErrorCode.ORGANIZATION_STATE_INVALID });
    });

    it('is closed by an administrator only, and a redelivered system transition changes nothing', async () => {
      const { organizationId } = await agencyWithAdministrator();
      const support = await staffPerson(harness, 'support@example.test', [
        PlatformRole.SupportAgent,
      ]);
      const administrator = await staffPerson(harness, 'admin@example.test', [
        PlatformRole.Administrator,
      ]);
      const changer = use(OrganizationStatusChanger);

      await expect(
        use(CloseOrganizationUseCase).execute(await support.subject(), organizationId, REASON),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      await expect(
        use(CloseOrganizationUseCase).execute(
          await administrator.subject(),
          organizationId,
          REASON,
        ),
      ).resolves.toMatchObject({ status: OrganizationStatus.Closed });

      await expect(
        harness.dataSource.transaction((manager) =>
          changer.applyBySystem(manager, organizationId, 'activate', 'late event'),
        ),
      ).resolves.toBeNull();
      await expect(
        use(SuspendOrganizationUseCase).execute(
          await administrator.subject(),
          randomUUID(),
          REASON,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    });

    it('refuses staff actions to people without the role, before looking anything up', async () => {
      const { founder, organizationId } = await agencyWithAdministrator();

      for (const target of [organizationId, randomUUID()]) {
        await expect(
          use(SuspendOrganizationUseCase).execute(await founder.subject(), target, REASON),
        ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      }
    });
  });

  describe('invitations and memberships (ORG-009, ORG-010, ORG-012)', () => {
    it('invites, shows the invitation to the invitee, and makes them a member when they accept', async () => {
      const { founder, organizationId } = await agencyWithAdministrator();
      const agent = await person(harness, 'Agent@Example.test');

      const { invitation } = await use(InviteMemberUseCase).execute(
        await founder.subject(),
        organizationId,
        { email: ' agent@example.TEST ', role: OrganizationRole.Agent },
      );
      const mine = await use(ListMyInvitationsUseCase).execute(await agent.subject(), {});
      expect(mine.items.map((item) => item.invitation.id)).toEqual([invitation.id]);
      expect(mine.items[0]?.organizationDisplayName).toBe('Accra Homes');

      const membership = await use(AcceptInvitationUseCase).execute(
        await agent.subject(),
        invitation.id,
      );

      expect(membership.membership).toMatchObject({
        role: OrganizationRole.Agent,
        status: 'active',
      });
      expect((await agent.subject()).memberships).toEqual([
        { organizationId, role: OrganizationRole.Agent },
      ]);
      const stored = await harness.dataSource.query<
        Array<{ status: string; email_normalized: string | null }>
      >(`SELECT status, email_normalized FROM organization_invitations WHERE id = $1`, [
        invitation.id,
      ]);
      expect(stored[0]).toEqual({ status: 'accepted', email_normalized: null });
      expect(await audits(AuditAction.OrganizationMemberJoined)).toHaveLength(1);
      expect(
        (await use(ListMyInvitationsUseCase).execute(await agent.subject(), {})).items,
      ).toEqual([]);
    });

    it('answers an invitation that is not open to the caller exactly as one that does not exist', async () => {
      const { founder, organizationId } = await agencyWithAdministrator();
      const invitee = await person(harness, 'invitee@example.test');
      const eavesdropper = await person(harness, 'eavesdropper@example.test');
      const { invitation } = await use(InviteMemberUseCase).execute(
        await founder.subject(),
        organizationId,
        { email: invitee.email, role: OrganizationRole.Agent },
      );
      const accept = async (who: Person, id: string) =>
        use(AcceptInvitationUseCase).execute(await who.subject(), id);

      const theirs = await accept(eavesdropper, invitation.id).catch((error: unknown) => error);
      const nobodys = await accept(eavesdropper, randomUUID()).catch((error: unknown) => error);
      expect(theirs).toMatchObject({ code: ErrorCode.INVITATION_INVALID });
      expect(nobodys).toMatchObject({
        code: ErrorCode.INVITATION_INVALID,
        message: (theirs as Error).message,
      });

      // Built before the clock moves, since the access token would lapse too.
      const inviteeLater = await invitee.subject();
      harness.clock.advanceDays(15);
      await expect(
        use(AcceptInvitationUseCase).execute(inviteeLater, invitation.id),
      ).rejects.toMatchObject({ code: ErrorCode.INVITATION_INVALID });
    });

    it('refuses a second open invitation to one address, replaces a lapsed one, and can be withdrawn', async () => {
      const { founder, organizationId } = await agencyWithAdministrator();
      const invitee = await person(harness, 'invitee@example.test');
      // Built before the clock moves, since the access tokens would lapse too.
      const administrator = await founder.subject();
      const inviteeSubject = await invitee.subject();
      const invite = () =>
        use(InviteMemberUseCase).execute(administrator, organizationId, {
          email: invitee.email,
          role: OrganizationRole.ReadOnly,
        });

      await invite();
      await expect(invite()).rejects.toMatchObject({ code: ErrorCode.CONFLICT });
      harness.clock.advanceDays(15);
      const { invitation } = await invite();
      const [lapsed] = await harness.dataSource.query<Array<{ status: string }>>(
        `SELECT status FROM organization_invitations WHERE id <> $1`,
        [invitation.id],
      );
      expect(lapsed?.status).toBe(InvitationStatus.Revoked);

      await use(RevokeInvitationUseCase).execute(administrator, organizationId, invitation.id);
      await expect(
        use(AcceptInvitationUseCase).execute(inviteeSubject, invitation.id),
      ).rejects.toMatchObject({ code: ErrorCode.INVITATION_INVALID });
    });

    it('lets only administrators invite, change roles and remove others', async () => {
      const { founder, organizationId } = await agencyWithAdministrator();
      const agent = await person(harness, 'agent@example.test');
      const colleague = await person(harness, 'colleague@example.test');
      const outsider = await person(harness, 'outsider@example.test');
      await addMember(harness, founder, organizationId, agent);
      const theirs = await addMember(harness, founder, organizationId, colleague);
      const membershipId = theirs.membership.id;

      await expect(
        use(InviteMemberUseCase).execute(await agent.subject(), organizationId, {
          email: 'x@example.test',
          role: OrganizationRole.Agent,
        }),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      await expect(
        use(ChangeMembershipRoleUseCase).execute(
          await agent.subject(),
          organizationId,
          membershipId,
          OrganizationRole.Administrator,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      await expect(
        use(RemoveMembershipUseCase).execute(
          await outsider.subject(),
          organizationId,
          membershipId,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });

      const promoted = await use(ChangeMembershipRoleUseCase).execute(
        await founder.subject(),
        organizationId,
        membershipId,
        OrganizationRole.Finance,
      );
      expect(promoted.membership.role).toBe(OrganizationRole.Finance);
      expect((await colleague.subject()).memberships).toEqual([
        { organizationId, role: OrganizationRole.Finance },
      ]);
    });

    it('ends a removed member’s access at once, keeps their history, and publishes it for their leads', async () => {
      const { founder, organizationId } = await agencyWithAdministrator();
      const agent = await person(harness, 'agent@example.test');
      const { membership } = await addMember(harness, founder, organizationId, agent);

      await use(RemoveMembershipUseCase).execute(
        await founder.subject(),
        organizationId,
        membership.id,
      );

      expect((await agent.subject()).memberships).toEqual([]);
      await expect(
        use(GetOrganizationUseCase).execute(await agent.subject(), organizationId),
      ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
      expect(await membershipRow(organizationId, agent.userId)).toMatchObject({
        status: 'removed',
      });
      const removal = await harness.dataSource
        .getRepository(OutboxEventEntity)
        .findOneByOrFail({ eventType: 'organization.member_removed' });
      expect(removal.payload).toMatchObject({
        organizationId,
        userId: agent.userId,
        membershipId: membership.id,
      });
      const listed = await use(ListMembershipsUseCase).execute(
        await founder.subject(),
        organizationId,
        {},
      );
      expect(listed.items.map((item) => item.membership.userId)).toEqual([founder.userId]);
    });

    it('lets a member leave', async () => {
      const { founder, organizationId } = await agencyWithAdministrator();
      const agent = await person(harness, 'agent@example.test');
      const { membership } = await addMember(harness, founder, organizationId, agent);

      await use(RemoveMembershipUseCase).execute(
        await agent.subject(),
        organizationId,
        membership.id,
      );

      expect((await agent.subject()).memberships).toEqual([]);
    });
  });

  describe('the last administrator (ORG-011)', () => {
    it('cannot be demoted, removed or leave', async () => {
      const { founder, organizationId } = await agencyWithAdministrator();
      const { id } = (await membershipRow(organizationId, founder.userId))!;

      await expect(
        use(ChangeMembershipRoleUseCase).execute(
          await founder.subject(),
          organizationId,
          id,
          OrganizationRole.Agent,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.LAST_ADMINISTRATOR });
      await expect(
        use(RemoveMembershipUseCase).execute(await founder.subject(), organizationId, id),
      ).rejects.toMatchObject({ code: ErrorCode.LAST_ADMINISTRATOR });
      expect(await membershipRow(organizationId, founder.userId)).toMatchObject({
        role: OrganizationRole.Administrator,
        status: 'active',
      });
    });

    it('is not lost when a platform administrator removes members either', async () => {
      const { founder, organizationId } = await agencyWithAdministrator();
      const administrator = await staffPerson(harness, 'admin@example.test', [
        PlatformRole.Administrator,
      ]);
      const { id } = (await membershipRow(organizationId, founder.userId))!;

      await expect(
        use(RemoveMembershipUseCase).execute(await administrator.subject(), organizationId, id),
      ).rejects.toMatchObject({ code: ErrorCode.LAST_ADMINISTRATOR });
    });

    it('survives two administrators demoting each other at the same moment', async () => {
      const { founder, organizationId } = await agencyWithAdministrator();
      const partner = await person(harness, 'partner@example.test');
      await addMember(harness, founder, organizationId, partner, OrganizationRole.Administrator);
      const founders = (await membershipRow(organizationId, founder.userId))!.id;
      const partners = (await membershipRow(organizationId, partner.userId))!.id;

      const [founderSubject, partnerSubject] = await Promise.all([
        founder.subject(),
        partner.subject(),
      ]);
      const results = await Promise.allSettled([
        use(ChangeMembershipRoleUseCase).execute(
          founderSubject,
          organizationId,
          partners,
          OrganizationRole.Agent,
        ),
        use(ChangeMembershipRoleUseCase).execute(
          partnerSubject,
          organizationId,
          founders,
          OrganizationRole.Agent,
        ),
      ]);

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const [refusal] = results.filter((result) => result.status === 'rejected');
      // The loser either finds itself demoted (no longer allowed) or finds it
      // would remove the last administrator; both leave one administrator.
      expect([ErrorCode.FORBIDDEN, ErrorCode.LAST_ADMINISTRATOR]).toContain(
        (refusal as PromiseRejectedResult).reason.code,
      );
      const [counted] = await harness.dataSource.query<Array<{ administrators: number }>>(
        `SELECT count(*)::int AS administrators FROM organization_memberships
          WHERE organization_id = $1 AND role = 'org_administrator' AND status = 'active'`,
        [organizationId],
      );
      expect(counted?.administrators).toBe(1);
    });

    it('is kept by the database even when the use-case is bypassed, under concurrency', async () => {
      const { founder, organizationId } = await agencyWithAdministrator();
      const partner = await person(harness, 'partner@example.test');
      await addMember(harness, founder, organizationId, partner, OrganizationRole.Administrator);
      const first = harness.dataSource.createQueryRunner();
      const second = harness.dataSource.createQueryRunner();
      await Promise.all([first.connect(), second.connect()]);
      try {
        await first.startTransaction();
        await second.startTransaction();
        await first.query(
          `UPDATE organization_memberships SET role = 'org_agent' WHERE organization_id = $1 AND user_id = $2`,
          [organizationId, founder.userId],
        );
        await second.query(
          `UPDATE organization_memberships SET role = 'org_agent' WHERE organization_id = $1 AND user_id = $2`,
          [organizationId, partner.userId],
        );

        const results = await Promise.allSettled([
          first.commitTransaction(),
          second.commitTransaction(),
        ]);

        expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
        const [refusal] = results.filter((result) => result.status === 'rejected');
        expect(String((refusal as PromiseRejectedResult).reason)).toMatch(
          /at least one administrator/,
        );
      } finally {
        for (const runner of [first, second]) {
          if (runner.isTransactionActive) {
            await runner.rollbackTransaction();
          }
          await runner.release();
        }
      }
    });
  });

  describe('agent profiles (ORG-013, LEG-002)', () => {
    it('records the licence an agent practises under, by the agent or an administrator, with a derived status', async () => {
      const { founder, organizationId } = await agencyWithAdministrator();
      const agent = await person(harness, 'agent@example.test');
      const colleague = await person(harness, 'colleague@example.test');
      await addMember(harness, founder, organizationId, agent);
      await addMember(harness, founder, organizationId, colleague);

      const own = await use(PutAgentProfileUseCase).execute(
        await agent.subject(),
        organizationId,
        agent.userId,
        LICENCE,
      );
      expect(own.profile).toMatchObject({
        licenceNumber: LICENCE.licenceNumber,
        licenceExpiresOn: '2027-06-30',
      });
      expect(own.licenceStatus).toBe(LicenceStatus.Unverified);
      // The end of 30 June 2027 in Accra.
      expect(own.lapsesAt?.toISOString()).toBe('2027-07-01T00:00:00.000Z');

      await expect(
        use(PutAgentProfileUseCase).execute(
          await founder.subject(),
          organizationId,
          colleague.userId,
          LICENCE,
        ),
      ).resolves.toBeDefined();
      await expect(
        use(PutAgentProfileUseCase).execute(
          await colleague.subject(),
          organizationId,
          agent.userId,
          LICENCE,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      await expect(
        use(PutAgentProfileUseCase).execute(
          await founder.subject(),
          organizationId,
          randomUUID(),
          LICENCE,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });

      const members = await use(ListMembershipsUseCase).execute(
        await founder.subject(),
        organizationId,
        {},
      );
      const agentEntry = members.items.find((item) => item.membership.userId === agent.userId);
      expect(agentEntry?.agentProfile?.licenceStatus).toBe(LicenceStatus.Unverified);
      expect(agentEntry?.displayName).toBe('Test Person');
      expect(await audits(AuditAction.AgentProfileChanged)).toHaveLength(2);
    });
  });

  describe('branches (ORG-007)', () => {
    it('opens branches with names unique within the organization, ignoring case', async () => {
      const { founder, organizationId } = await agencyWithAdministrator();

      await use(CreateBranchUseCase).execute(await founder.subject(), organizationId, 'East Legon');
      await expect(
        use(CreateBranchUseCase).execute(await founder.subject(), organizationId, ' east LEGON '),
      ).rejects.toMatchObject({ code: ErrorCode.CONFLICT });

      const other = await createOrganization(harness, founder, { displayName: 'Other' });
      await use(CreateBranchUseCase).execute(await founder.subject(), other, 'East Legon');
      const page = await use(ListBranchesUseCase).execute(
        await founder.subject(),
        organizationId,
        {},
      );
      expect(page.items.map((branch) => branch.name)).toEqual(['East Legon']);
    });
  });
});
