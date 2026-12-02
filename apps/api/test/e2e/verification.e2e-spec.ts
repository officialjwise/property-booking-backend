import {
  ErrorCode,
  OrganizationNoticeKind,
  OrganizationType,
  PlatformRole,
  VerificationLevel,
  VerificationOutcome,
  VerificationSubjectType,
  type CursorPage,
  type EvidenceAccessGrantView,
  type EvidenceView,
  type OrganizationNoticeView,
  type OrganizationView,
  type VerificationCaseView,
} from '@officialjwise/property-booking-contracts';
import { ApprovalExpiryJob } from '../../src/modules/verification/application/verification-jobs';
import { jpegWithLocation, pdf } from '../support/evidence-files';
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
 * The prompt's journey, over HTTP: submit a verification case with evidence,
 * review it, approve it, let it expire. And INV-D7 at the door: a moderator
 * reaching for verification evidence is refused at every route.
 */
describe('verification (e2e)', () => {
  let harness: HttpHarness;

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
    return bearer(await signInOverHttp(harness, email));
  }

  async function staff(email: string, role: PlatformRole) {
    await registerOverHttp(harness, email);
    const passwordOnly = await signInOverHttp(harness, email);
    const userId = await userIdOf(harness, passwordOnly);
    const { secret } = await enableTotpOverHttp(harness, passwordOnly);
    await grantRoleDirectly(userId, role);
    return bearer(await signInWithTotpOverHttp(harness, email, secret));
  }

  async function organizationWithCase(administrator: string) {
    const organization = (
      await harness
        .http()
        .post(api('/organizations'))
        .set('Authorization', administrator)
        .send({
          type: OrganizationType.Agency,
          legalName: 'Accra Homes Limited',
          displayName: 'Accra Homes',
          countryCode: 'GH',
        })
        .expect(201)
    ).body as OrganizationView;
    const opened = (
      await harness
        .http()
        .post(api('/verification-cases'))
        .set('Authorization', administrator)
        .send({
          organizationId: organization.id,
          subjectType: VerificationSubjectType.OrganizationLegal,
          subjectId: organization.id,
        })
        .expect(201)
    ).body as VerificationCaseView;
    return { organization, opened };
  }

  const uploadTo = (administrator: string, caseId: string, file: Buffer, filename: string) =>
    harness
      .http()
      .post(api(`/verification-cases/${caseId}/evidence`))
      .set('Authorization', administrator)
      .field('kind', 'registration_certificate')
      .attach('file', file, { filename, contentType: 'application/pdf' });

  it('submits a case with evidence, reviews it, approves it, and lets it expire', async () => {
    const administrator = await signedUp('admin@agency.test');
    const officer = await staff('officer@platform.test', PlatformRole.VerificationOfficer);
    const { organization, opened } = await organizationWithCase(administrator);

    // Mislabelled: an image whose name and declared type say PDF.
    const evidence = (
      await uploadTo(administrator, opened.id, jpegWithLocation(), 'certificate.pdf').expect(201)
    ).body as EvidenceView;
    expect(evidence).toMatchObject({ status: 'quarantined', contentType: 'image/jpeg' });
    expect(Object.keys(evidence).sort()).toEqual(
      [
        'caseId',
        'contentType',
        'id',
        'kind',
        'rejectionReason',
        'scannedAt',
        'sizeBytes',
        'status',
        'uploadedAt',
      ].sort(),
    );
    await uploadTo(
      administrator,
      opened.id,
      Buffer.from('#!/bin/sh\nrm -rf /'),
      'certificate.pdf',
    ).expect(422);
    await harness
      .http()
      .post(api(`/verification-cases/${opened.id}/submissions`))
      .set('Authorization', administrator)
      .expect(201);
    await harness.deliverOutbox();

    const queue = (
      await harness.http().get(api('/verification-queue')).set('Authorization', officer).expect(200)
    ).body as CursorPage<VerificationCaseView>;
    expect(queue.items.map((item) => item.id)).toEqual([opened.id]);
    await harness
      .http()
      .post(api(`/verification-cases/${opened.id}/claims`))
      .set('Authorization', officer)
      .expect(201);
    const grant = (
      await harness
        .http()
        .post(api(`/verification-evidence/${evidence.id}/access-grants`))
        .set('Authorization', officer)
        .expect(201)
    ).body as EvidenceAccessGrantView;
    const link = new URL(grant.url);
    const file = await harness.http().get(`${link.pathname}${link.search}`).expect(200);
    expect(file.headers['content-type']).toBe('image/jpeg');
    expect(file.headers['cache-control']).toMatch(/no-store/);
    expect(Buffer.from(file.body as Buffer).toString('latin1')).not.toMatch(/GPSLatitude/);

    const validUntil = new Date(Date.now() + 1_500).toISOString();
    const approved = (
      await harness
        .http()
        .post(api(`/verification-cases/${opened.id}/decisions`))
        .set('Authorization', officer)
        .send({
          outcome: VerificationOutcome.Approved,
          reason: 'Certificate of incorporation examined.',
          level: VerificationLevel.DocumentsExamined,
          validUntil,
        })
        .expect(201)
    ).body as VerificationCaseView;
    expect(approved).toMatchObject({ status: 'approved', validUntil, claim: null });
    await harness.deliverOutbox();
    const active = (
      await harness
        .http()
        .get(api(`/organizations/${organization.id}`))
        .set('Authorization', administrator)
        .expect(200)
    ).body as OrganizationView;
    expect(active.status).toBe('active');

    // Let it expire.
    await new Promise((resolve) => setTimeout(resolve, 1_600));
    await harness.app.get(ApprovalExpiryJob).run();
    await harness.deliverOutbox();
    const expired = (
      await harness
        .http()
        .get(api(`/verification-cases/${opened.id}`))
        .set('Authorization', administrator)
        .expect(200)
    ).body as VerificationCaseView;
    expect(expired).toMatchObject({ status: 'expired', claim: null, prechecks: null });
    const notices = (
      await harness
        .http()
        .get(api(`/organizations/${organization.id}/notices`))
        .set('Authorization', administrator)
        .expect(200)
    ).body as CursorPage<OrganizationNoticeView>;
    expect(notices.items.map((notice) => notice.kind)).toContain(
      OrganizationNoticeKind.VerificationExpired,
    );
  });

  it('refuses a moderator every way to verification evidence (INV-D7, SRS 3.1)', async () => {
    const administrator = await signedUp('admin@agency.test');
    const officer = await staff('officer@platform.test', PlatformRole.VerificationOfficer);
    const moderator = await staff('moderator@platform.test', PlatformRole.Moderator);
    const { opened } = await organizationWithCase(administrator);
    const evidence = (await uploadTo(administrator, opened.id, pdf(), 'deed.pdf').expect(201))
      .body as EvidenceView;
    await harness
      .http()
      .post(api(`/verification-cases/${opened.id}/submissions`))
      .set('Authorization', administrator)
      .expect(201);
    await harness.deliverOutbox();
    await harness
      .http()
      .post(api(`/verification-cases/${opened.id}/claims`))
      .set('Authorization', officer)
      .expect(201);
    const grant = (
      await harness
        .http()
        .post(api(`/verification-evidence/${evidence.id}/access-grants`))
        .set('Authorization', officer)
        .expect(201)
    ).body as EvidenceAccessGrantView;

    await harness
      .http()
      .get(api(`/verification-cases/${opened.id}`))
      .set('Authorization', moderator)
      .expect(404);
    await harness
      .http()
      .get(api(`/verification-cases/${opened.id}/evidence`))
      .set('Authorization', moderator)
      .expect(404);
    const refused = await harness
      .http()
      .post(api(`/verification-evidence/${evidence.id}/access-grants`))
      .set('Authorization', moderator)
      .expect(403);
    expect(refused.body.error.code).toBe(ErrorCode.FORBIDDEN);
    await harness
      .http()
      .get(api('/verification-queue'))
      .set('Authorization', moderator)
      .expect(403);
    // A link issued to the officer, with its signature altered, opens nothing.
    const forged = new URL(grant.url);
    forged.searchParams.set('signature', '0'.repeat(64));
    await harness
      .http()
      .get(`${forged.pathname}${forged.search}`)
      .set('Authorization', moderator)
      .expect(404);
  });
});
