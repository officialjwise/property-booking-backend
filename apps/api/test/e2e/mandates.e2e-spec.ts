import { randomUUID } from 'node:crypto';
import {
  AuthorityCondition,
  CommissionBasis,
  ListingIntent,
  OrganizationNoticeKind,
  OrganizationType,
  OwnerKind,
  PlatformRole,
  VerificationLevel,
  VerificationOutcome,
  VerificationSubjectType,
  type AgentProfileView,
  type CursorPage,
  type EligibilityView,
  type MandateView,
  type OrganizationNoticeView,
  type OrganizationView,
  type VerificationCaseView,
} from '@officialjwise/property-booking-contracts';
import { getTestDataSource } from '../database-harness';
import { pdf } from '../support/evidence-files';
import {
  api,
  bearer,
  bootHttp,
  enableTotpOverHttp,
  grantRoleDirectly,
  registerOverHttp,
  signInOverHttp,
  signInWithTotpOverHttp,
  userIdOf,
  type HttpHarness,
} from '../support/http-harness';

/**
 * INV-D2 and ORG-017 over HTTP, at the boundary phase 2 owns: grant a
 * mandate, find the agency eligible to publish under it, revoke it, find it
 * ineligible at once, and see the withdrawal event delivered and the agency
 * told. The listing-withdrawal half of INV-D2 is phase 3's: its catalogue
 * consumes the same `mandate.revoked` event.
 */
describe('mandates (e2e)', () => {
  let harness: HttpHarness;
  const DAY_MS = 86_400_000;

  beforeAll(async () => {
    harness = await bootHttp();
  });

  beforeEach(async () => {
    await harness.reset();
  });

  afterAll(async () => {
    await harness.close();
  });

  async function signedUp(email: string) {
    await registerOverHttp(harness, email);
    const tokens = await signInOverHttp(harness, email);
    return { as: bearer(tokens), userId: await userIdOf(harness, tokens) };
  }

  async function officer() {
    const { as: passwordOnly, userId } = await signedUp('officer@platform.test');
    const { secret } = await enableTotpOverHttp(harness, { accessToken: passwordOnly.slice(7) });
    await grantRoleDirectly(userId, PlatformRole.VerificationOfficer);
    return bearer(await signInWithTotpOverHttp(harness, 'officer@platform.test', secret));
  }

  async function organization(as: string, body: object): Promise<OrganizationView> {
    return (
      await harness
        .http()
        .post(api('/organizations'))
        .set('Authorization', as)
        .send(body)
        .expect(201)
    ).body as OrganizationView;
  }

  /** Open, evidence, submit, claim and approve a case, all over HTTP. */
  async function verified(
    administrator: string,
    reviewer: string,
    organizationId: string,
    subjectType: VerificationSubjectType,
    subjectId: string,
    days = 30,
  ) {
    const opened = (
      await harness
        .http()
        .post(api('/verification-cases'))
        .set('Authorization', administrator)
        .send({ organizationId, subjectType, subjectId })
        .expect(201)
    ).body as VerificationCaseView;
    await harness
      .http()
      .post(api(`/verification-cases/${opened.id}/evidence`))
      .set('Authorization', administrator)
      .field('kind', 'other')
      .attach('file', pdf(), { filename: 'evidence.pdf', contentType: 'application/pdf' })
      .expect(201);
    await harness
      .http()
      .post(api(`/verification-cases/${opened.id}/submissions`))
      .set('Authorization', administrator)
      .expect(201);
    await harness.deliverOutbox();
    await harness
      .http()
      .post(api(`/verification-cases/${opened.id}/claims`))
      .set('Authorization', reviewer)
      .expect(201);
    await harness
      .http()
      .post(api(`/verification-cases/${opened.id}/decisions`))
      .set('Authorization', reviewer)
      .send({
        outcome: VerificationOutcome.Approved,
        reason: 'Examined.',
        level: VerificationLevel.DocumentsExamined,
        validUntil: new Date(Date.now() + days * DAY_MS).toISOString(),
      })
      .expect(201);
    await harness.deliverOutbox();
  }

  it('grants, is eligible to publish, revokes, is ineligible at once, and delivers the withdrawal event as a notice', async () => {
    const reviewer = await officer();
    const owner = await signedUp('owner@owner.test');
    const agent = await signedUp('agent@agency.test');
    const owners = await organization(owner.as, {
      type: OrganizationType.Owner,
      ownerKind: OwnerKind.Individual,
      legalName: 'Mensah Family',
      displayName: 'Mensah Family',
      countryCode: 'GH',
    });
    const agency = await organization(agent.as, {
      type: OrganizationType.Agency,
      legalName: 'Accra Homes Limited',
      displayName: 'Accra Homes',
      countryCode: 'GH',
    });
    await verified(
      owner.as,
      reviewer,
      owners.id,
      VerificationSubjectType.OrganizationLegal,
      owners.id,
    );
    await verified(
      agent.as,
      reviewer,
      agency.id,
      VerificationSubjectType.OrganizationLegal,
      agency.id,
    );

    // Phase 2 has no endpoint that creates a property: phase 3's catalogue
    // does. Its identity and owner are recorded here as that would.
    const propertyId = randomUUID();
    await (
      await getTestDataSource()
    ).query(
      `INSERT INTO properties (id, organization_id, created_by, created_at) VALUES ($1, $2, $3, now())`,
      [propertyId, owners.id, owner.userId],
    );
    await verified(
      owner.as,
      reviewer,
      owners.id,
      VerificationSubjectType.PropertyAuthority,
      propertyId,
    );
    const profile = (
      await harness
        .http()
        .put(api(`/organizations/${agency.id}/agent-profiles/${agent.userId}`))
        .set('Authorization', agent.as)
        .send({
          licenceNumber: 'REAC/B/2026/31',
          licenceClass: 'broker',
          issuingAuthority: 'Real Estate Agency Council',
          licenceExpiresOn: '2030-12-31',
        })
        .expect(200)
    ).body as AgentProfileView;
    await verified(
      agent.as,
      reviewer,
      agency.id,
      VerificationSubjectType.AgencyLicence,
      profile.id,
    );

    const mandate = (
      await harness
        .http()
        .post(api('/mandates'))
        .set('Authorization', owner.as)
        .send({
          grantingOrganizationId: owners.id,
          receivingOrganizationId: agency.id,
          propertyIds: [propertyId],
          intents: [ListingIntent.Sale],
          isExclusive: true,
          startsAt: new Date(Date.now() - 60_000).toISOString(),
          endsAt: new Date(Date.now() + 90 * DAY_MS).toISOString(),
          commission: { basis: CommissionBasis.Percentage, rateBasisPoints: 250 },
        })
        .expect(201)
    ).body as MandateView;
    expect(mandate.status).toBe('draft');
    await harness
      .http()
      .post(api(`/mandates/${mandate.id}/acceptances`))
      .set('Authorization', agent.as)
      .expect(201);

    const eligibility = async () =>
      (
        await harness
          .http()
          .get(api(`/organizations/${agency.id}/publishing-eligibility`))
          .query({ propertyId, intent: ListingIntent.Sale })
          .set('Authorization', agent.as)
          .expect(200)
      ).body as EligibilityView;

    expect(await eligibility()).toMatchObject({
      eligible: true,
      unmetConditions: [],
      authority: { basis: 'mandate', mandateId: mandate.id },
    });

    const revoked = (
      await harness
        .http()
        .post(api(`/mandates/${mandate.id}/revocations`))
        .set('Authorization', owner.as)
        .send({ reason: 'Sold privately.' })
        .expect(201)
    ).body as MandateView;
    expect(revoked).toMatchObject({ status: 'revoked', revocationReason: 'Sold privately.' });

    // At once, before the outbox has delivered anything.
    expect(await eligibility()).toMatchObject({
      eligible: false,
      unmetConditions: [AuthorityCondition.AuthorityHeld],
      authority: null,
    });

    await harness.deliverOutbox();
    const [delivery] = await (
      await getTestDataSource()
    ).query<Array<{ status: string }>>(
      `SELECT status FROM outbox_events WHERE event_type = 'mandate.revoked'`,
    );
    expect(delivery?.status).toBe('delivered');
    const notices = (
      await harness
        .http()
        .get(api(`/organizations/${agency.id}/notices`))
        .set('Authorization', agent.as)
        .expect(200)
    ).body as CursorPage<OrganizationNoticeView>;
    expect(
      notices.items.find((notice) => notice.kind === OrganizationNoticeKind.MandateRevoked),
    ).toMatchObject({
      reason: 'Sold privately.',
      reference: { type: 'mandate', id: mandate.id },
      details: { coverage: [{ propertyId, intent: ListingIntent.Sale }] },
    });
  });
});
