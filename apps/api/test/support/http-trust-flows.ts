import {
  OrganizationType,
  VerificationLevel,
  VerificationOutcome,
  VerificationSubjectType,
  type EvidenceKind,
  type EvidenceView,
  type OrganizationView,
  type PlatformRole,
  type VerificationCaseView,
} from '@officialjwise/property-booking-contracts';
import { pdf } from './evidence-files';
import {
  api,
  bearer,
  enableTotpOverHttp,
  grantRoleDirectly,
  registerOverHttp,
  signInOverHttp,
  signInWithTotpOverHttp,
  userIdOf,
  type HttpHarness,
} from './http-harness';

const YEAR_MS = 365 * 86_400_000;

/** A registered person's bearer header. */
export async function signedUpOverHttp(harness: HttpHarness, email: string): Promise<string> {
  await registerOverHttp(harness, email);
  return bearer(await signInOverHttp(harness, email));
}

/** Platform staff holding `role`, signed in with a second factor so the role is effective. */
export async function staffOverHttp(
  harness: HttpHarness,
  email: string,
  role: PlatformRole,
): Promise<string> {
  await registerOverHttp(harness, email);
  const passwordOnly = await signInOverHttp(harness, email);
  const userId = await userIdOf(harness, passwordOnly);
  const { secret } = await enableTotpOverHttp(harness, passwordOnly);
  await grantRoleDirectly(userId, role);
  return bearer(await signInWithTotpOverHttp(harness, email, secret));
}

/** Opens a case, adds one file of evidence and submits it. Returns the case and the evidence. */
export async function submittedCaseOverHttp(
  harness: HttpHarness,
  administrator: string,
  organizationId: string,
  subjectType: VerificationSubjectType,
  subjectId: string,
  evidence: { readonly kind: EvidenceKind; readonly file: Buffer; readonly contentType: string },
): Promise<{ readonly caseId: string; readonly evidenceId: string }> {
  const opened = (
    await harness
      .http()
      .post(api('/verification-cases'))
      .set('Authorization', administrator)
      .send({ organizationId, subjectType, subjectId })
      .expect(201)
  ).body as VerificationCaseView;
  const uploaded = (
    await harness
      .http()
      .post(api(`/verification-cases/${opened.id}/evidence`))
      .set('Authorization', administrator)
      .field('kind', evidence.kind)
      .attach('file', evidence.file, { filename: 'evidence', contentType: evidence.contentType })
      .expect(201)
  ).body as EvidenceView;
  await harness
    .http()
    .post(api(`/verification-cases/${opened.id}/submissions`))
    .set('Authorization', administrator)
    .expect(201);
  await harness.deliverOutbox();
  return { caseId: opened.id, evidenceId: uploaded.id };
}

/** The officer claims and approves a submitted case for a year. */
export async function approveOverHttp(
  harness: HttpHarness,
  officer: string,
  caseId: string,
): Promise<void> {
  await harness
    .http()
    .post(api(`/verification-cases/${caseId}/claims`))
    .set('Authorization', officer)
    .expect(201);
  await harness
    .http()
    .post(api(`/verification-cases/${caseId}/decisions`))
    .set('Authorization', officer)
    .send({
      outcome: VerificationOutcome.Approved,
      reason: 'Documents examined and consistent.',
      level: VerificationLevel.DocumentsExamined,
      validUntil: new Date(Date.now() + YEAR_MS).toISOString(),
    })
    .expect(201);
  await harness.deliverOutbox();
}

/** An organization taken through legal verification to `active`, over HTTP. */
export async function activeOrganizationOverHttp(
  harness: HttpHarness,
  administrator: string,
  officer: string,
  displayName = 'Accra Homes',
  certificate: Buffer = pdf(),
): Promise<{
  readonly organization: OrganizationView;
  readonly legalCaseId: string;
  readonly evidenceId: string;
}> {
  const organization = (
    await harness
      .http()
      .post(api('/organizations'))
      .set('Authorization', administrator)
      .send({
        type: OrganizationType.Agency,
        legalName: `${displayName} Limited`,
        displayName,
        countryCode: 'GH',
      })
      .expect(201)
  ).body as OrganizationView;
  const { caseId, evidenceId } = await submittedCaseOverHttp(
    harness,
    administrator,
    organization.id,
    VerificationSubjectType.OrganizationLegal,
    organization.id,
    { kind: 'registration_certificate', file: certificate, contentType: 'application/pdf' },
  );
  await approveOverHttp(harness, officer, caseId);
  return { organization, legalCaseId: caseId, evidenceId };
}
