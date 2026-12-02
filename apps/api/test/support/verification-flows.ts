import {
  EvidenceKind,
  VerificationLevel,
  VerificationOutcome,
  VerificationSubjectType,
} from '@officialjwise/property-booking-contracts';
import {
  OpenVerificationCaseUseCase,
  SubmitVerificationCaseUseCase,
} from '../../src/modules/verification/application/case.use-cases';
import { UploadEvidenceUseCase } from '../../src/modules/verification/application/evidence.use-cases';
import {
  ClaimVerificationCaseUseCase,
  DecideVerificationCaseUseCase,
} from '../../src/modules/verification/application/review.use-cases';
import { pdf } from './evidence-files';
import type { ApplicationHarness } from './identity-harness';
import type { Person } from './organization-flows';

const DAY_MS = 86_400_000;

/** Opens, evidences and submits a case through the use-cases. Returns the case id. */
export async function submittedCase(
  harness: ApplicationHarness,
  administrator: Person,
  organizationId: string,
  subjectType: VerificationSubjectType,
  subjectId: string,
): Promise<string> {
  const opened = await harness.moduleRef
    .get(OpenVerificationCaseUseCase)
    .execute(await administrator.subject(), { organizationId, subjectType, subjectId });
  const caseId = opened.verificationCase.id;
  await harness.moduleRef
    .get(UploadEvidenceUseCase)
    .execute(await administrator.subject(), caseId, { content: pdf(), kind: EvidenceKind.Other });
  await harness.moduleRef
    .get(SubmitVerificationCaseUseCase)
    .execute(await administrator.subject(), caseId);
  await harness.deliverOutbox(); // scans the evidence, and moves the organization on a legal case
  return caseId;
}

/** An officer claims and approves a submitted case, valid for `days` from the harness clock. */
export async function approve(
  harness: ApplicationHarness,
  officer: Person,
  caseId: string,
  days = 365,
  validUntil?: Date,
): Promise<void> {
  await harness.moduleRef
    .get(ClaimVerificationCaseUseCase)
    .execute(await officer.subject(), caseId);
  await harness.moduleRef
    .get(DecideVerificationCaseUseCase)
    .execute(await officer.subject(), caseId, {
      outcome: VerificationOutcome.Approved,
      reason: 'Documents examined and consistent.',
      level: VerificationLevel.DocumentsExamined,
      validUntil: validUntil ?? new Date(harness.clock.nowMs() + days * DAY_MS),
    });
  await harness.deliverOutbox();
}

/** Takes an organization through legal verification to `active`. */
export async function verifyOrganization(
  harness: ApplicationHarness,
  administrator: Person,
  officer: Person,
  organizationId: string,
  days = 365,
): Promise<string> {
  const caseId = await submittedCase(
    harness,
    administrator,
    organizationId,
    VerificationSubjectType.OrganizationLegal,
    organizationId,
  );
  await approve(harness, officer, caseId, days);
  return caseId;
}
