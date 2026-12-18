import { randomUUID } from 'node:crypto';
import {
  OrganizationRole,
  OrganizationType,
  type CursorPage,
  type InvitationView,
  type MembershipView,
  type OrganizationView,
} from '@officialjwise/property-booking-contracts';
import type { Test } from 'supertest';
import { buildOpenApiDocument } from '../../src/bootstrap/swagger';
import { getTestDataSource } from '../database-harness';
import { pdf } from '../support/evidence-files';
import {
  api,
  bearer,
  bootHttp,
  registerOverHttp,
  signInOverHttp,
  type HttpHarness,
} from '../support/http-harness';

/**
 * NFR-026 and the phase 2 prompt: cross-organization denial on every
 * identifier-bearing route this phase adds. "Every" is mechanical: the routes
 * come from the generated OpenAPI document, so a new route without a case
 * here fails the first test. Each case is made by the administrator of a
 * rival organization, with real identifiers belonging to the victim, and is
 * answered as if the resource did not exist; staff routes refuse outright.
 */

/** Payout details the victim sets, and the rival tries to. */
const PAYOUT_DETAILS = {
  method: 'bank_account',
  accountHolder: 'Victim Homes Ltd',
  institutionCode: 'GCB',
  accountNumber: '4410023456789012',
};

/** A minimal PNG for the logo routes. */
const LOGO = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  ...[
    ['IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])],
    ['IDAT', Buffer.from([0x78, 0x9c, 0x63, 0, 0, 0, 2, 0, 1])],
    ['IEND', Buffer.alloc(0)],
  ].map(([type, data]) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE((data as Buffer).length);
    return Buffer.concat([
      length,
      Buffer.from(type as string, 'latin1'),
      data as Buffer,
      Buffer.alloc(4),
    ]);
  }),
]);
describe('cross-organization denial on every phase 2 identifier route (NFR-026, e2e)', () => {
  let harness: HttpHarness;
  let world: World;

  interface World {
    readonly victim: OrganizationView;
    readonly rivalOrganization: OrganizationView;
    readonly victimAdmin: string;
    readonly rivalAdmin: string;
    readonly victimMember: MembershipView;
    readonly victimMemberUserId: string;
    readonly victimInvitation: InvitationView;
    readonly victimCaseId: string;
    readonly victimEvidenceId: string;
    readonly victimMandateId: string;
    readonly victimPropertyId: string;
    readonly victimFlagId: string;
    readonly victimDecisionId: string;
    readonly victimAppealId: string;
  }

  /** Path prefixes of the routes this phase adds. */
  const PHASE_2 = [
    /^\/api\/v1\/organizations/,
    /^\/api\/v1\/admin\/organizations/,
    /^\/api\/v1\/organization-invitations/,
    /^\/api\/v1\/verification-/,
    /^\/api\/v1\/mandates/,
    /^\/api\/v1\/content-reports/,
    /^\/api\/v1\/moderation-/,
  ];

  /**
   * Routes under a phase 2 prefix that a later phase added. Each is proven in
   * that phase's own cross-organization test, which covers it by prefix:
   * phase 3's catalogue routes in catalogue-authorization.e2e-spec.ts.
   */
  const LATER_PHASES = [
    /^\/api\/v1\/organizations\/\{organizationId\}\/(properties|listings)\b/,
    // Phase 5: engagement-authorization.e2e-spec.ts.
    /^\/api\/v1\/organizations\/\{organizationId\}\/(leads|lead-settings|lead-statistics|conversations|offers|viewings|viewing-settings)\b/,
    // Phase 6: stays-authorization.e2e-spec.ts.
    /^\/api\/v1\/organizations\/\{organizationId\}\/(cancellation-policies|bookings)\b/,
    // Phase 8: storefronts.e2e-spec.ts, by prefix.
    /^\/api\/v1\/organizations\/\{organizationId\}\/storefront\b/,
    // Phase 8: advertising.e2e-spec.ts, by prefix.
    /^\/api\/v1\/organizations\/\{organizationId\}\/ad-campaigns\b/,
    // Phase 8 slice 3: subscriptions.e2e-spec.ts, by prefix, which also
    // proves a signed-out caller refused and nothing written.
    /^\/api\/v1\/organizations\/\{organizationId\}\/(subscription|subscription-invoices|entitlements)\b/,
    // Phase 8 slice 5: analytics.e2e-spec.ts, by prefix: another organization's
    // administrator, a member who is not an administrator, and anyone signed out.
    /^\/api\/v1\/organizations\/\{organizationId\}\/analytics\b/,
  ];

  type Case = (w: World, as: string) => Test;

  /** One or more requests per route, each expected to be refused. */
  const CASES: Record<string, { readonly status: number; readonly requests: readonly Case[] }> = {
    'GET /api/v1/organizations/{organizationId}': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .get(api(`/organizations/${w.victim.id}`))
            .set('Authorization', as),
      ],
    },
    'GET /api/v1/organizations/{organizationId}/notices': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .get(api(`/organizations/${w.victim.id}/notices`))
            .set('Authorization', as),
      ],
    },
    'GET /api/v1/organizations/{organizationId}/memberships': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .get(api(`/organizations/${w.victim.id}/memberships`))
            .set('Authorization', as),
      ],
    },
    'PATCH /api/v1/organizations/{organizationId}/memberships/{membershipId}': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .patch(api(`/organizations/${w.victim.id}/memberships/${w.victimMember.id}`))
            .set('Authorization', as)
            .send({ role: OrganizationRole.Administrator }),
        // The rival's own organization in the path, the victim's member in it.
        (w, as) =>
          harness
            .http()
            .patch(api(`/organizations/${w.rivalOrganization.id}/memberships/${w.victimMember.id}`))
            .set('Authorization', as)
            .send({ role: OrganizationRole.Administrator }),
      ],
    },
    'DELETE /api/v1/organizations/{organizationId}/memberships/{membershipId}': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .delete(api(`/organizations/${w.victim.id}/memberships/${w.victimMember.id}`))
            .set('Authorization', as),
        (w, as) =>
          harness
            .http()
            .delete(
              api(`/organizations/${w.rivalOrganization.id}/memberships/${w.victimMember.id}`),
            )
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/organizations/{organizationId}/invitations': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .post(api(`/organizations/${w.victim.id}/invitations`))
            .set('Authorization', as)
            .send({ email: 'mole@example.test', role: OrganizationRole.Administrator }),
      ],
    },
    'DELETE /api/v1/organizations/{organizationId}/invitations/{invitationId}': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .delete(api(`/organizations/${w.victim.id}/invitations/${w.victimInvitation.id}`))
            .set('Authorization', as),
        (w, as) =>
          harness
            .http()
            .delete(
              api(`/organizations/${w.rivalOrganization.id}/invitations/${w.victimInvitation.id}`),
            )
            .set('Authorization', as),
      ],
    },
    'PUT /api/v1/organizations/{organizationId}/agent-profiles/{userId}': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .put(api(`/organizations/${w.victim.id}/agent-profiles/${w.victimMemberUserId}`))
            .set('Authorization', as)
            .send(LICENCE),
        (w, as) =>
          harness
            .http()
            .put(
              api(
                `/organizations/${w.rivalOrganization.id}/agent-profiles/${w.victimMemberUserId}`,
              ),
            )
            .set('Authorization', as)
            .send(LICENCE),
      ],
    },
    'POST /api/v1/organizations/{organizationId}/branches': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .post(api(`/organizations/${w.victim.id}/branches`))
            .set('Authorization', as)
            .send({ name: 'Rival branch' }),
      ],
    },
    'GET /api/v1/organizations/{organizationId}/branches': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .get(api(`/organizations/${w.victim.id}/branches`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/organization-invitations/{invitationId}/acceptances': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .post(api(`/organization-invitations/${w.victimInvitation.id}/acceptances`))
            .set('Authorization', as),
      ],
    },
    // Verification: an organization's cases are its own; officers' routes are officers' alone.
    'GET /api/v1/verification-cases/{caseId}': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .get(api(`/verification-cases/${w.victimCaseId}`))
            .set('Authorization', as),
      ],
    },
    'GET /api/v1/verification-cases/{caseId}/evidence': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .get(api(`/verification-cases/${w.victimCaseId}/evidence`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/verification-cases/{caseId}/evidence': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .post(api(`/verification-cases/${w.victimCaseId}/evidence`))
            .set('Authorization', as)
            .field('kind', 'other')
            .attach('file', pdf('planted'), {
              filename: 'planted.pdf',
              contentType: 'application/pdf',
            }),
      ],
    },
    'POST /api/v1/verification-cases/{caseId}/submissions': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .post(api(`/verification-cases/${w.victimCaseId}/submissions`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/verification-cases/{caseId}/claims': {
      status: 403,
      requests: [
        (w, as) =>
          harness
            .http()
            .post(api(`/verification-cases/${w.victimCaseId}/claims`))
            .set('Authorization', as),
      ],
    },
    'DELETE /api/v1/verification-cases/{caseId}/claims/current': {
      status: 403,
      requests: [
        (w, as) =>
          harness
            .http()
            .delete(api(`/verification-cases/${w.victimCaseId}/claims/current`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/verification-cases/{caseId}/decisions': {
      status: 403,
      requests: [
        (w, as) =>
          harness
            .http()
            .post(api(`/verification-cases/${w.victimCaseId}/decisions`))
            .set('Authorization', as)
            .send({ outcome: 'rejected', reason: 'Hostile decision' }),
      ],
    },
    'POST /api/v1/verification-evidence/{evidenceId}/access-grants': {
      status: 403,
      requests: [
        (w, as) =>
          harness
            .http()
            .post(api(`/verification-evidence/${w.victimEvidenceId}/access-grants`))
            .set('Authorization', as),
      ],
    },
    // Public by design, the signature its credential: a forged one opens nothing.
    'GET /api/v1/verification-evidence/{evidenceId}/content': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .get(api(`/verification-evidence/${w.victimEvidenceId}/content`))
            .query({
              grant: w.victimCaseId,
              expires: String(Date.now() + 60_000),
              signature: 'a'.repeat(64),
            })
            .set('Authorization', as),
      ],
    },
    // Mandates: both parties see one, nobody else does.
    'GET /api/v1/mandates/{mandateId}': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .get(api(`/mandates/${w.victimMandateId}`))
            .set('Authorization', as),
      ],
    },
    'GET /api/v1/mandates/{mandateId}/versions': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .get(api(`/mandates/${w.victimMandateId}/versions`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/mandates/{mandateId}/acceptances': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .post(api(`/mandates/${w.victimMandateId}/acceptances`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/mandates/{mandateId}/versions': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .post(api(`/mandates/${w.victimMandateId}/versions`))
            .set('Authorization', as)
            .send({ endsAt: new Date(Date.now() + 400 * 86_400_000).toISOString() }),
      ],
    },
    'POST /api/v1/mandates/{mandateId}/revocations': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .post(api(`/mandates/${w.victimMandateId}/revocations`))
            .set('Authorization', as)
            .send({ reason: 'Hostile revocation' }),
      ],
    },
    'GET /api/v1/organizations/{organizationId}/publishing-eligibility': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .get(api(`/organizations/${w.victim.id}/publishing-eligibility`))
            .query({ propertyId: w.victimPropertyId, intent: 'sale' })
            .set('Authorization', as),
      ],
    },
    'GET /api/v1/organizations/{organizationId}/commercial-terms': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .get(api(`/organizations/${w.victim.id}/commercial-terms`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/admin/organizations/{organizationId}/commercial-terms': {
      status: 403,
      requests: [
        (w, as) =>
          harness
            .http()
            .post(api(`/admin/organizations/${w.victim.id}/commercial-terms`))
            .set('Authorization', as)
            .send({ commissionRateBasisPoints: 0, payoutSchedule: 'weekly' }),
      ],
    },
    // Moderation: the queue and its decisions are moderators' alone; what was
    // decided about an organization's content is that organization's.
    'GET /api/v1/organizations/{organizationId}/moderation-decisions': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .get(api(`/organizations/${w.victim.id}/moderation-decisions`))
            .set('Authorization', as),
      ],
    },
    // Public by design, and only for an active organization that is not taken
    // down: the victim is a draft, so there is nothing to see.
    'GET /api/v1/organizations/{organizationId}/public-profile': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .get(api(`/organizations/${w.victim.id}/public-profile`))
            .set('Authorization', as),
      ],
    },
    // The victim has a logo, so a 404 means hidden, not absent.
    'PUT /api/v1/organizations/{organizationId}/logo': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .put(api(`/organizations/${w.victim.id}/logo`))
            .set('Authorization', as)
            .attach('file', LOGO, 'rival.png'),
      ],
    },
    'DELETE /api/v1/organizations/{organizationId}/logo': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .delete(api(`/organizations/${w.victim.id}/logo`))
            .set('Authorization', as),
      ],
    },
    // PAY-049. The victim has payout details, so a 404 means hidden, not absent.
    'GET /api/v1/organizations/{organizationId}/payout-beneficiary': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .get(api(`/organizations/${w.victim.id}/payout-beneficiary`))
            .set('Authorization', as),
      ],
    },
    'GET /api/v1/organizations/{organizationId}/work-counts': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .get(api(`/organizations/${w.victim.id}/work-counts`))
            .set('Authorization', as),
      ],
    },
    'PUT /api/v1/organizations/{organizationId}/payout-beneficiary': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .put(api(`/organizations/${w.victim.id}/payout-beneficiary`))
            .set('Authorization', as)
            .set('Idempotency-Key', 'rival-payout-details')
            .send(PAYOUT_DETAILS),
      ],
    },
    // Public only while the organization is active; the victim is a draft.
    'GET /api/v1/organizations/{organizationId}/logo': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .get(api(`/organizations/${w.victim.id}/logo`))
            .set('Authorization', as),
      ],
    },
    'GET /api/v1/moderation-flags/{flagId}': {
      status: 403,
      requests: [
        (w, as) =>
          harness
            .http()
            .get(api(`/moderation-flags/${w.victimFlagId}`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/moderation-flags/{flagId}/claims': {
      status: 403,
      requests: [
        (w, as) =>
          harness
            .http()
            .post(api(`/moderation-flags/${w.victimFlagId}/claims`))
            .set('Authorization', as),
      ],
    },
    'DELETE /api/v1/moderation-flags/{flagId}/claims/current': {
      status: 403,
      requests: [
        (w, as) =>
          harness
            .http()
            .delete(api(`/moderation-flags/${w.victimFlagId}/claims/current`))
            .set('Authorization', as),
      ],
    },
    'POST /api/v1/moderation-flags/{flagId}/decisions': {
      status: 403,
      requests: [
        (w, as) =>
          harness
            .http()
            .post(api(`/moderation-flags/${w.victimFlagId}/decisions`))
            .set('Authorization', as)
            .send({ action: 'take_down', reason: 'Hostile take-down' }),
      ],
    },
    'POST /api/v1/moderation-decisions/{decisionId}/appeals': {
      status: 404,
      requests: [
        (w, as) =>
          harness
            .http()
            .post(api(`/moderation-decisions/${w.victimDecisionId}/appeals`))
            .set('Authorization', as)
            .send({ statement: 'Hostile appeal' }),
      ],
    },
    'POST /api/v1/moderation-appeals/{appealId}/decisions': {
      status: 403,
      requests: [
        (w, as) =>
          harness
            .http()
            .post(api(`/moderation-appeals/${w.victimAppealId}/decisions`))
            .set('Authorization', as)
            .send({ outcome: 'overturned', reason: 'Hostile restoration' }),
      ],
    },
    // Staff routes: refused outright to anyone without the staff role.
    'POST /api/v1/admin/organizations/{organizationId}/suspensions': {
      status: 403,
      requests: [
        (w, as) =>
          harness
            .http()
            .post(api(`/admin/organizations/${w.victim.id}/suspensions`))
            .set('Authorization', as)
            .send({ reason: 'Hostile takedown attempt' }),
      ],
    },
    'POST /api/v1/admin/organizations/{organizationId}/reinstatements': {
      status: 403,
      requests: [
        (w, as) =>
          harness
            .http()
            .post(api(`/admin/organizations/${w.victim.id}/reinstatements`))
            .set('Authorization', as)
            .send({ reason: 'Hostile reinstatement attempt' }),
      ],
    },
    'POST /api/v1/admin/organizations/{organizationId}/closures': {
      status: 403,
      requests: [
        (w, as) =>
          harness
            .http()
            .post(api(`/admin/organizations/${w.victim.id}/closures`))
            .set('Authorization', as)
            .send({ reason: 'Hostile closure attempt' }),
      ],
    },
  };

  const LICENCE = {
    licenceNumber: 'REAC/B/2026/9',
    licenceClass: 'broker',
    issuingAuthority: 'Real Estate Agency Council',
    licenceExpiresOn: '2027-06-30',
  };

  async function signedUp(email: string) {
    await registerOverHttp(harness, email);
    return bearer(await signInOverHttp(harness, email));
  }

  async function organizationOf(as: string, displayName: string): Promise<OrganizationView> {
    return (
      await harness
        .http()
        .post(api('/organizations'))
        .set('Authorization', as)
        .send({
          type: OrganizationType.Agency,
          legalName: displayName,
          displayName,
          countryCode: 'GH',
        })
        .expect(201)
    ).body as OrganizationView;
  }

  beforeAll(async () => {
    // Payout details answer FEATURE_DISABLED unless guest payments are on
    // (ADR-0010); this matrix proves their tenant scoping on the dormant path.
    harness = await bootHttp({ guestPayments: true });
    await harness.reset();
    const victimAdmin = await signedUp('victim.admin@example.test');
    const victimAgent = await signedUp('victim.agent@example.test');
    const rivalAdmin = await signedUp('rival.admin@example.test');
    const victim = await organizationOf(victimAdmin, 'Victim Homes');
    const rivalOrganization = await organizationOf(rivalAdmin, 'Rival Homes');
    await harness
      .http()
      .put(api(`/organizations/${victim.id}/logo`))
      .set('Authorization', victimAdmin)
      .attach('file', LOGO, 'logo.png')
      .expect(200);
    await harness
      .http()
      .put(api(`/organizations/${victim.id}/payout-beneficiary`))
      .set('Authorization', victimAdmin)
      .set('Idempotency-Key', 'victim-payout-details')
      .send(PAYOUT_DETAILS)
      .expect(200);

    const toAgent = (
      await harness
        .http()
        .post(api(`/organizations/${victim.id}/invitations`))
        .set('Authorization', victimAdmin)
        .send({ email: 'victim.agent@example.test', role: OrganizationRole.Agent })
        .expect(201)
    ).body as InvitationView;
    const victimMember = (
      await harness
        .http()
        .post(api(`/organization-invitations/${toAgent.id}/acceptances`))
        .set('Authorization', victimAgent)
        .expect(201)
    ).body as MembershipView;
    // An open invitation, addressed to someone who is not the rival.
    const victimInvitation = (
      await harness
        .http()
        .post(api(`/organizations/${victim.id}/invitations`))
        .set('Authorization', victimAdmin)
        .send({ email: 'future.agent@example.test', role: OrganizationRole.Agent })
        .expect(201)
    ).body as InvitationView;

    const victimCase = (
      await harness
        .http()
        .post(api('/verification-cases'))
        .set('Authorization', victimAdmin)
        .send({
          organizationId: victim.id,
          subjectType: 'organization_legal',
          subjectId: victim.id,
        })
        .expect(201)
    ).body as { id: string };
    const victimEvidence = (
      await harness
        .http()
        .post(api(`/verification-cases/${victimCase.id}/evidence`))
        .set('Authorization', victimAdmin)
        .field('kind', 'registration_certificate')
        .attach('file', pdf(), { filename: 'certificate.pdf', contentType: 'application/pdf' })
        .expect(201)
    ).body as { id: string };

    // The victim owns a property, recorded as phase 3's catalogue will, and
    // has offered a mandate over it to a partner the rival has nothing to do with.
    const victimPropertyId = randomUUID();
    const database = await getTestDataSource();
    const [victimAdminRow] = await database.query<Array<{ id: string }>>(
      `SELECT id FROM users WHERE email_normalized = 'victim.admin@example.test'`,
    );
    await database.query(
      `INSERT INTO properties (id, organization_id, created_by, created_at) VALUES ($1, $2, $3, now())`,
      [victimPropertyId, victim.id, victimAdminRow!.id],
    );
    const partnerAdmin = await signedUp('partner.admin@example.test');
    const partner = await organizationOf(partnerAdmin, 'Partner Homes');
    const victimMandate = (
      await harness
        .http()
        .post(api('/mandates'))
        .set('Authorization', victimAdmin)
        .send({
          grantingOrganizationId: victim.id,
          receivingOrganizationId: partner.id,
          propertyIds: [victimPropertyId],
          intents: ['sale'],
          isExclusive: true,
          startsAt: new Date().toISOString(),
          endsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
          commission: { basis: 'percentage', rateBasisPoints: 250 },
        })
        .expect(201)
    ).body as { id: string };

    // A moderation history about the victim's profile: a flag, a take-down
    // and its pending appeal, recorded directly so the victim stays a draft.
    const victimFlagId = randomUUID();
    const victimDecisionId = randomUUID();
    const victimAppealId = randomUUID();
    await database.query(
      `INSERT INTO content_flags (id, organization_id, content_type, content_id, severity, reasons,
         status, report_count, first_reported_at, last_reported_at, queue_key, decided_at)
       VALUES ($1, $2, 'profile', $2, 'low', ARRAY['spam'], 'actioned', 1, now(), now(), now(), now())`,
      [victimFlagId, victim.id],
    );
    await database.query(
      `INSERT INTO moderation_decisions (id, flag_id, organization_id, content_type, content_id,
         action, reason, reason_code, decided_by, decided_at)
       VALUES ($1, $2, $3, 'profile', $3, 'take_down', 'Fixture take-down', 'spam', $4, now())`,
      [victimDecisionId, victimFlagId, victim.id, victimAdminRow!.id],
    );
    await database.query(
      `INSERT INTO moderation_appeals (id, decision_id, organization_id, appellant_id, statement,
         original_decider_id, status, created_at)
       VALUES ($1, $2, $3, $4, 'Fixture appeal', $4, 'pending', now())`,
      [victimAppealId, victimDecisionId, victim.id, victimAdminRow!.id],
    );

    world = {
      victim,
      rivalOrganization,
      victimAdmin,
      rivalAdmin,
      victimMember,
      victimMemberUserId: victimMember.userId,
      victimInvitation,
      victimCaseId: victimCase.id,
      victimEvidenceId: victimEvidence.id,
      victimMandateId: victimMandate.id,
      victimPropertyId,
      victimFlagId,
      victimDecisionId,
      victimAppealId,
    };
  });

  afterAll(async () => {
    await harness.close();
  });

  function identifierRoutes(): string[] {
    const document = buildOpenApiDocument(harness.app);
    const keys: string[] = [];
    for (const [path, item] of Object.entries(document.paths)) {
      if (
        !path.includes('{') ||
        !PHASE_2.some((prefix) => prefix.test(path)) ||
        LATER_PHASES.some((later) => later.test(path))
      ) {
        continue;
      }
      for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
        if (item[method]) {
          keys.push(`${method.toUpperCase()} ${path}`);
        }
      }
    }
    return keys.sort();
  }

  it('has a case for every identifier-bearing route of this phase', () => {
    expect(Object.keys(CASES).sort()).toEqual(identifierRoutes());
  });

  it.each(Object.keys(CASES))('%s refuses another organization’s administrator', async (key) => {
    const { status, requests } = CASES[key]!;
    for (const request of requests) {
      const response = await request(world, world.rivalAdmin);
      expect({ key, status: response.status }).toEqual({ key, status });
    }
  });

  it('refuses another organization’s administrator the victim’s case list', async () => {
    const response = await harness
      .http()
      .get(api('/verification-cases'))
      .query({ organizationId: world.victim.id })
      .set('Authorization', world.rivalAdmin);
    expect(response.status).toBe(404);
  });

  it('refuses another organization’s administrator the victim’s mandate list, and granting in its name', async () => {
    await harness
      .http()
      .get(api('/mandates'))
      .query({ organizationId: world.victim.id })
      .set('Authorization', world.rivalAdmin)
      .expect(404);
    await harness
      .http()
      .post(api('/mandates'))
      .set('Authorization', world.rivalAdmin)
      .send({
        grantingOrganizationId: world.victim.id,
        receivingOrganizationId: world.rivalOrganization.id,
        propertyIds: [world.victimPropertyId],
        intents: ['sale'],
        isExclusive: false,
        startsAt: new Date().toISOString(),
        endsAt: new Date(Date.now() + 86_400_000).toISOString(),
        commission: { basis: 'percentage', rateBasisPoints: 100 },
      })
      .expect(404);
  });

  it('left the victim exactly as it was', async () => {
    const members = (
      await harness
        .http()
        .get(api(`/organizations/${world.victim.id}/memberships`))
        .set('Authorization', world.victimAdmin)
        .expect(200)
    ).body as CursorPage<MembershipView>;
    const organization = (
      await harness
        .http()
        .get(api(`/organizations/${world.victim.id}`))
        .set('Authorization', world.victimAdmin)
        .expect(200)
    ).body as OrganizationView;

    expect(organization.status).toBe('draft');
    expect(members.items).toHaveLength(2);
    expect(members.items.find((member) => member.id === world.victimMember.id)).toMatchObject({
      role: OrganizationRole.Agent,
      agentProfile: null,
    });
  });
});
