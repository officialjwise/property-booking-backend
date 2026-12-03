import type { Type } from '@nestjs/common';
import {
  AuthorityCondition,
  CommissionBasis,
  ErrorCode,
  ListingIntent,
  MandateStatus,
  OrganizationNoticeKind,
  PayoutSchedule,
  PlatformRole,
  VerificationSubjectType,
  asIsoDate,
} from '@officialjwise/property-booking-contracts';
import { inForceAt } from '../../src/modules/mandates/domain/mandates';
import {
  EligibilityQueries,
  AuthorityQueries,
} from '../../src/modules/mandates/application/authority.queries';
import {
  MANDATE_EXPIRY_INTERVAL_MS,
  MandateExpiryJob,
} from '../../src/modules/mandates/application/mandate-jobs';
import {
  AcceptMandateUseCase,
  GrantMandateUseCase,
  ListMandateVersionsUseCase,
  ReviseMandateUseCase,
  RevokeMandateUseCase,
} from '../../src/modules/mandates/application/mandate.use-cases';
import {
  ListCommercialTermsUseCase,
  OrganizationQueries,
  SetCommercialTermsUseCase,
} from '../../src/modules/organizations/application/commercial-terms/commercial-terms.use-cases';
import { ListOrganizationNoticesUseCase } from '../../src/modules/organizations/application/notices/organization-notices';
import { SuspendOrganizationUseCase } from '../../src/modules/organizations/application/organizations/organization-status-changer';
import { PutAgentProfileUseCase } from '../../src/modules/organizations/application/profiles/put-agent-profile.use-case';
import { ApprovalExpiryJob } from '../../src/modules/verification/application/verification-jobs';
import { OutboxEventEntity } from '../../src/modules/outbox/infrastructure/outbox-event.entity';
import { truncateAll } from '../database-harness';
import {
  authorityWorld,
  grantedMandate,
  mandateTerms,
  registerProperty,
  type AuthorityWorld,
} from '../support/authority-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { createOrganization, person, staffPerson } from '../support/organization-flows';

const DAY_MS = 86_400_000;

describe('mandates, authority and eligibility (ORG-016 to ORG-028, INV-D2, INV-D3)', () => {
  let harness: ApplicationHarness;
  let world: AuthorityWorld;

  beforeAll(async () => {
    harness = await bootApplication();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set('2026-06-01T09:00:00.000Z');
    world = await authorityWorld(harness);
  });

  afterAll(async () => {
    await harness.close();
  });

  const use = <T>(type: Type<T>): T => harness.moduleRef.get(type);
  const manager = () => harness.dataSource.manager;
  const authority = (organizationId = world.agency, intent: ListingIntent = ListingIntent.Sale) =>
    use(AuthorityQueries).authorityOver(manager(), {
      organizationId,
      propertyId: world.propertyId,
      intent,
      at: harness.clock.now(),
    });
  const eligibility = (purpose: 'forPublishing' | 'forViewingAssignment' = 'forPublishing') =>
    use(EligibilityQueries)[purpose](manager(), {
      organizationId: world.agency,
      agentUserId: world.agent.userId,
      propertyId: world.propertyId,
      intent: ListingIntent.Sale,
      at: harness.clock.now(),
    });
  const events = (eventType: string) =>
    harness.dataSource.getRepository(OutboxEventEntity).findBy({ eventType });

  describe('mandates (ORG-016 to ORG-018, ORG-022)', () => {
    it('gives no authority as an offer, and authority over its property and intent once accepted', async () => {
      const { mandate } = await use(GrantMandateUseCase).execute(
        await world.owner.subject(),
        mandateTerms(harness, world),
      );
      expect(mandate.status).toBe(MandateStatus.Draft);
      expect(await authority()).toBeNull();

      await use(AcceptMandateUseCase).execute(await world.agent.subject(), mandate.id);

      expect(await authority()).toEqual({ basis: 'mandate', mandateId: mandate.id });
      expect(await authority(world.agency, ListingIntent.ShortStay)).toBeNull();
      expect(await authority(world.ownerOrganization)).toEqual({
        basis: 'ownership',
        mandateId: null,
      });
    });

    it('is granted only by the owner over what it owns, and accepted only by the holder', async () => {
      const outsider = await person(harness, 'outsider@x.test');
      const outsiderOrganization = await createOrganization(harness, outsider);
      const theirs = await registerProperty(harness, outsider, outsiderOrganization);

      await expect(
        use(GrantMandateUseCase).execute(
          await world.owner.subject(),
          mandateTerms(harness, world, { propertyIds: [theirs] }),
        ),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
      await expect(
        use(GrantMandateUseCase).execute(await world.agent.subject(), mandateTerms(harness, world)),
      ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
      const { mandate } = await use(GrantMandateUseCase).execute(
        await world.owner.subject(),
        mandateTerms(harness, world),
      );
      await expect(
        use(AcceptMandateUseCase).execute(await world.owner.subject(), mandate.id),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
      await expect(
        use(AcceptMandateUseCase).execute(await outsider.subject(), mandate.id),
      ).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
    });

    it('has no authority behind it when the owner’s ownership is not verified', async () => {
      const unproven = await registerProperty(harness, world.owner, world.ownerOrganization);
      await grantedMandate(harness, world, { propertyIds: [unproven] });

      expect(
        await use(AuthorityQueries).authorityOver(manager(), {
          organizationId: world.agency,
          propertyId: unproven,
          intent: ListingIntent.Sale,
          at: harness.clock.now(),
        }),
      ).toBeNull();
    });
  });

  describe('exclusivity (ORG-020)', () => {
    async function secondAgency() {
      const other = await person(harness, 'other@agency.test');
      return {
        other,
        organizationId: await createOrganization(harness, other, { displayName: 'Other Agency' }),
      };
    }

    it('refuses a second mandate beside an exclusive one, naming the conflict, and allows non-exclusive ones together', async () => {
      const { organizationId } = await secondAgency();
      await grantedMandate(harness, world);

      for (const isExclusive of [true, false]) {
        const refusal = await use(GrantMandateUseCase)
          .execute(
            await world.owner.subject(),
            mandateTerms(harness, world, { receivingOrganizationId: organizationId, isExclusive }),
          )
          .catch((error: unknown) => error);
        expect(refusal).toMatchObject({ code: ErrorCode.EXCLUSIVE_MANDATE_CONFLICT });
        expect((refusal as { details: unknown[] }).details).toEqual([
          expect.objectContaining({ message: expect.stringContaining(world.propertyId) }),
        ]);
      }

      const rent = { intents: [ListingIntent.LongTermRent], isExclusive: false };
      await grantedMandate(harness, world, rent);
      await expect(
        use(GrantMandateUseCase).execute(
          await world.owner.subject(),
          mandateTerms(harness, world, { ...rent, receivingOrganizationId: organizationId }),
        ),
      ).resolves.toBeDefined();
    });

    it('is held by the database when two exclusive offers race', async () => {
      const { organizationId } = await secondAgency();
      const owner = await world.owner.subject();

      const results = await Promise.allSettled([
        use(GrantMandateUseCase).execute(owner, mandateTerms(harness, world)),
        use(GrantMandateUseCase).execute(
          owner,
          mandateTerms(harness, world, { receivingOrganizationId: organizationId }),
        ),
      ]);

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const [refusal] = results.filter((result) => result.status === 'rejected');
      expect((refusal as PromiseRejectedResult).reason.code).toBe(
        ErrorCode.EXCLUSIVE_MANDATE_CONFLICT,
      );
    });

    it('is refused by the database itself when the use-case is bypassed', async () => {
      const { organizationId } = await secondAgency();
      const exclusive = await grantedMandate(harness, world);
      // A legitimate non-exclusive mandate, for another intent...
      const { mandate: other } = await use(GrantMandateUseCase).execute(
        await world.owner.subject(),
        mandateTerms(harness, world, {
          receivingOrganizationId: organizationId,
          isExclusive: false,
          intents: [ListingIntent.LongTermRent],
        }),
      );
      const [exclusiveCoverage] = await harness.dataSource.query<Array<{ period: string }>>(
        `SELECT period::text FROM mandate_coverages WHERE mandate_id = $1`,
        [exclusive],
      );

      // ...given a coverage of the exclusive mandate's property, intent and
      // period, written straight into the table.
      await expect(
        harness.dataSource.query(
          `INSERT INTO mandate_coverages (mandate_id, granting_organization_id, receiving_organization_id,
             property_id, intent, is_exclusive, period, is_live)
           VALUES ($1, $2, $3, $4, 'sale', false, $5::tstzrange, true)`,
          [
            other.id,
            world.ownerOrganization,
            organizationId,
            world.propertyId,
            exclusiveCoverage!.period,
          ],
        ),
      ).rejects.toThrow(/mandate_coverages_exclusive_excl/);
    });

    it('frees the property once the exclusive mandate is revoked', async () => {
      const { organizationId } = await secondAgency();
      const mandateId = await grantedMandate(harness, world);
      await use(RevokeMandateUseCase).execute(
        await world.owner.subject(),
        mandateId,
        'Changed agency.',
      );

      await expect(
        use(GrantMandateUseCase).execute(
          await world.owner.subject(),
          mandateTerms(harness, world, { receivingOrganizationId: organizationId }),
        ),
      ).resolves.toBeDefined();
    });
  });

  describe('versions (ORG-021, ORG-023)', () => {
    it('makes a new version for new terms and keeps the old, readable as in force on its dates even after revocation', async () => {
      const mandateId = await grantedMandate(harness, world);
      const granted = harness.clock.now();
      // Built before the clock moves, since the access tokens would lapse too.
      const [owner, agent] = await Promise.all([world.owner.subject(), world.agent.subject()]);
      harness.clock.advanceDays(10);
      const revised = await use(ReviseMandateUseCase).execute(owner, mandateId, {
        commission: { basis: CommissionBasis.Percentage, rateBasisPoints: 300 },
      });
      expect(revised.current).toMatchObject({ version: 2, commissionRateBasisPoints: 300 });
      await use(RevokeMandateUseCase).execute(owner, mandateId, 'Sold privately.');

      const versions = (await use(ListMandateVersionsUseCase).execute(agent, mandateId, {})).items;
      expect(
        versions.map((version) => [version.version, version.commissionRateBasisPoints]),
      ).toEqual([
        [2, 300],
        [1, 250],
      ]);
      expect(
        inForceAt(versions, new Date(granted.getTime() + DAY_MS))?.commissionRateBasisPoints,
      ).toBe(250);
      expect(inForceAt(versions, harness.clock.now())?.commissionRateBasisPoints).toBe(300);
      await expect(
        harness.dataSource.query(`UPDATE mandate_versions SET commission_rate_basis_points = 1`),
      ).rejects.toThrow(/append-only/);
    });
  });

  describe('INV-D2: mandate revocation and expiry (ORG-017, ORG-019)', () => {
    it('removes authority at once, writes the event with the revocation, and the relay delivers it as a notice', async () => {
      const mandateId = await grantedMandate(harness, world);
      expect((await eligibility()).eligible).toBe(true);

      await use(RevokeMandateUseCase).execute(
        await world.owner.subject(),
        mandateId,
        'The owner sold privately.',
      );

      // At once, before anything has been delivered.
      expect(await authority()).toBeNull();
      expect((await eligibility()).unmetConditions).toEqual([AuthorityCondition.AuthorityHeld]);
      expect((await eligibility('forViewingAssignment')).unmetConditions).toEqual([
        AuthorityCondition.AuthorityHeld,
      ]);
      // Written in the revoking transaction: committed with it, still pending.
      const [revoked] = await events('mandate.revoked');
      expect(revoked).toMatchObject({ status: 'pending', aggregateId: mandateId });
      expect(revoked!.payload).toEqual({
        mandateId,
        grantingOrganizationId: world.ownerOrganization,
        receivingOrganizationId: world.agency,
        coverage: [{ propertyId: world.propertyId, intent: ListingIntent.Sale }],
        reason: 'The owner sold privately.',
        endedAt: harness.clock.now().toISOString(),
      });

      await harness.deliverOutbox();

      const [delivered] = await events('mandate.revoked');
      expect(delivered?.status).toBe('delivered');
      const notices = await use(ListOrganizationNoticesUseCase).execute(
        await world.agent.subject(),
        world.agency,
        {},
      );
      expect(
        notices.items.filter((notice) => notice.kind === OrganizationNoticeKind.MandateRevoked),
      ).toEqual([
        expect.objectContaining({
          reason: 'The owner sold privately.',
          referenceId: mandateId,
          details: expect.objectContaining({
            coverage: [{ propertyId: world.propertyId, intent: ListingIntent.Sale }],
          }),
        }),
      ]);
    });

    it('writes no event when the revocation fails', async () => {
      const mandateId = await grantedMandate(harness, world);
      await use(RevokeMandateUseCase).execute(await world.owner.subject(), mandateId, 'First.');

      await expect(
        use(RevokeMandateUseCase).execute(await world.owner.subject(), mandateId, 'Second.'),
      ).rejects.toMatchObject({ code: ErrorCode.MANDATE_STATE_INVALID });
      expect(await events('mandate.revoked')).toHaveLength(1);
    });

    it('removes authority at the end of the period, then the recorded sweep expires and announces it within its interval', async () => {
      const mandateId = await grantedMandate(harness, world, {
        endsAt: new Date(harness.clock.nowMs() + 30 * DAY_MS),
      });
      const [ownerSubject, agentSubject] = await Promise.all([
        world.owner.subject(),
        world.agent.subject(),
      ]);
      const endsAt = harness.clock.nowMs() + 30 * DAY_MS;

      harness.clock.set(new Date(endsAt));
      // Before any sweep: the period itself is what is read.
      expect(await authority()).toBeNull();
      expect((await eligibility()).unmetConditions).toContain(AuthorityCondition.AuthorityHeld);

      harness.clock.advanceSeconds(30);
      const run = await use(MandateExpiryJob).run();
      expect(run).toMatchObject({ outcome: 'succeeded', affected: 1 });
      expect(run.startedAt.getTime() - endsAt).toBeLessThanOrEqual(MANDATE_EXPIRY_INTERVAL_MS);
      const [expired] = await events('mandate.expired');
      expect(expired?.payload).toMatchObject({
        mandateId,
        reason: 'The mandate reached the end of its period',
      });
      const [recorded] = await harness.dataSource.query<
        Array<{ job: string; outcome: string; affected: number }>
      >(`SELECT job, outcome, affected FROM job_runs WHERE id = $1`, [run.id]);
      expect(recorded).toEqual({ job: 'mandate-expiry', outcome: 'succeeded', affected: 1 });

      await harness.deliverOutbox();
      for (const [subject, organizationId] of [
        [agentSubject, world.agency],
        [ownerSubject, world.ownerOrganization],
      ] as const) {
        const notices = await use(ListOrganizationNoticesUseCase).execute(
          subject,
          organizationId,
          {},
        );
        expect(notices.items.map((notice) => notice.kind)).toContain(
          OrganizationNoticeKind.MandateExpired,
        );
      }
      await expect(use(MandateExpiryJob).run()).resolves.toMatchObject({ affected: 0 });
    });
  });

  describe('INV-D3: licence and standing (TRU-017, TRU-021, ORG-004)', () => {
    beforeEach(async () => {
      await grantedMandate(harness, world, {
        endsAt: new Date(harness.clock.nowMs() + 400 * DAY_MS),
      });
    });

    it('is eligible to publish and to be assigned a viewing when everything holds', async () => {
      await expect(eligibility()).resolves.toMatchObject({ eligible: true, unmetConditions: [] });
      await expect(eligibility('forViewingAssignment')).resolves.toMatchObject({ eligible: true });
    });

    it('blocks publication and viewing assignment at once when the licence verification lapses', async () => {
      harness.clock.advanceDays(200);

      for (const purpose of ['forPublishing', 'forViewingAssignment'] as const) {
        expect((await eligibility(purpose)).unmetConditions).toEqual([
          AuthorityCondition.LicenceValid,
        ]);
      }
      // The sweep then announces it, and the organization is told.
      await use(ApprovalExpiryJob).run();
      await harness.deliverOutbox();
      const [lapsed] = await harness.dataSource.query<Array<{ count: number }>>(
        `SELECT count(*)::int AS count FROM organization_notices
          WHERE organization_id = $1 AND kind = 'verification_expired'`,
        [world.agency],
      );
      expect(lapsed?.count).toBeGreaterThanOrEqual(1);
    });

    it('blocks them at once when the licence’s details change and its approval ends', async () => {
      await use(PutAgentProfileUseCase).execute(
        await world.agent.subject(),
        world.agency,
        world.agent.userId,
        {
          licenceNumber: 'REAC/B/2026/77-RENEWED',
          licenceClass: 'broker',
          issuingAuthority: 'Real Estate Agency Council',
          licenceExpiresOn: asIsoDate('2028-12-31'),
        },
      );

      expect((await eligibility()).unmetConditions).toEqual([AuthorityCondition.LicenceValid]);
    });

    it('blocks them at once when the organization leaves active', async () => {
      const support = await staffPerson(harness, 'support@platform.test', [
        PlatformRole.SupportAgent,
      ]);
      await use(SuspendOrganizationUseCase).execute(
        await support.subject(),
        world.agency,
        'Complaints under review.',
      );

      expect((await eligibility()).unmetConditions).toEqual([
        AuthorityCondition.OrganizationActive,
      ]);
      expect((await eligibility('forViewingAssignment')).unmetConditions).toEqual([
        AuthorityCondition.OrganizationActive,
      ]);
    });

    it('propagates the organization’s verification expiry to publishing eligibility', async () => {
      harness.clock.advanceDays(366);

      const { unmetConditions } = await eligibility();
      expect(unmetConditions).toContain(AuthorityCondition.OrganizationVerified);
      expect(
        await use(AuthorityQueries).authorityOver(manager(), {
          organizationId: world.ownerOrganization,
          propertyId: world.propertyId,
          intent: ListingIntent.Sale,
          at: harness.clock.now(),
        }),
      ).toBeNull(); // the owner's property authority lapsed too
    });

    it('needs no licence for an owner acting on its own property', async () => {
      const owned = await use(EligibilityQueries).forPublishing(manager(), {
        organizationId: world.ownerOrganization,
        agentUserId: world.owner.userId,
        propertyId: world.propertyId,
        intent: ListingIntent.Sale,
        at: harness.clock.now(),
      });
      expect(owned).toMatchObject({ eligible: true, authority: { basis: 'ownership' } });
    });
  });

  describe('commercial terms (ORG-024 to ORG-027)', () => {
    it('is set by finance staff as versions, read by the organization, and in force by instant', async () => {
      const finance = await staffPerson(harness, 'finance@platform.test', [
        PlatformRole.FinanceOperator,
      ]);
      const [financeSubject, agent] = await Promise.all([finance.subject(), world.agent.subject()]);
      const first = await use(SetCommercialTermsUseCase).execute(financeSubject, world.agency, {
        commissionRateBasisPoints: 1000,
        payoutSchedule: PayoutSchedule.Monthly,
      });
      harness.clock.advanceDays(30);
      await use(SetCommercialTermsUseCase).execute(financeSubject, world.agency, {
        commissionRateBasisPoints: 800,
        payoutSchedule: PayoutSchedule.Weekly,
      });

      const listed = await use(ListCommercialTermsUseCase).execute(agent, world.agency, {});
      expect(listed.items.map((terms) => terms.version)).toEqual([2, 1]);
      const queries = use(OrganizationQueries);
      expect(
        (await queries.termsInForceAt(manager(), world.agency, first.effectiveFrom))
          ?.commissionRateBasisPoints,
      ).toBe(1000);
      expect(
        (await queries.termsInForceAt(manager(), world.agency, harness.clock.now()))
          ?.commissionRateBasisPoints,
      ).toBe(800);
      await expect(
        use(SetCommercialTermsUseCase).execute(agent, world.agency, {
          commissionRateBasisPoints: 0,
          payoutSchedule: PayoutSchedule.Weekly,
        }),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      expect(VerificationSubjectType.PropertyAuthority).toBe('property_authority');
    });
  });
});
