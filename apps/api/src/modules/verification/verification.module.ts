import { Module } from '@nestjs/common';
import { JobsModule } from '@/common/jobs/jobs.module';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { OutboxModule } from '@/modules/outbox/public';
import {
  VerificationCasesController,
  VerificationEvidenceController,
  VerificationQueueController,
} from './api/verification.controller';
import {
  GetVerificationCaseUseCase,
  ListVerificationCasesUseCase,
  OpenVerificationCaseUseCase,
  SubmitVerificationCaseUseCase,
} from './application/case.use-cases';
import {
  EvidenceLinkSigner,
  EvidenceScanHandler,
  IssueEvidenceAccessUseCase,
  ListEvidenceUseCase,
  ReadEvidenceContentUseCase,
  UploadEvidenceUseCase,
} from './application/evidence.use-cases';
import {
  ClaimVerificationCaseUseCase,
  DecideVerificationCaseUseCase,
  ReleaseVerificationClaimUseCase,
  VerificationQueueUseCase,
} from './application/review.use-cases';
import {
  ApprovalExpiryJob,
  EvidenceRetentionJob,
  LicencePrecheckHandler,
} from './application/verification-jobs';
import { ApprovalEnder, VerificationQueries } from './application/verification-queries';
import { CaseTransitions, VerificationSubjectRegistry } from './application/verification-support';
import { VERIFICATION_ADAPTERS } from './infrastructure/adapters';

/**
 * Verification: cases, evidence, decisions, licence pre-checks and the
 * officers' queue. TRU-001 to TRU-021, ADM-006 to ADM-011. It never imports
 * the modules whose subjects it verifies: they register resolvers in
 * `VerificationSubjectRegistry` and react to its events.
 */
@Module({
  imports: [AuditModule, AuthorizationModule, OutboxModule, JobsModule],
  controllers: [
    VerificationCasesController,
    VerificationQueueController,
    VerificationEvidenceController,
  ],
  providers: [
    ...VERIFICATION_ADAPTERS,
    VerificationSubjectRegistry,
    CaseTransitions,
    VerificationQueries,
    ApprovalEnder,
    OpenVerificationCaseUseCase,
    GetVerificationCaseUseCase,
    ListVerificationCasesUseCase,
    SubmitVerificationCaseUseCase,
    UploadEvidenceUseCase,
    EvidenceScanHandler,
    ListEvidenceUseCase,
    EvidenceLinkSigner,
    IssueEvidenceAccessUseCase,
    ReadEvidenceContentUseCase,
    VerificationQueueUseCase,
    ClaimVerificationCaseUseCase,
    ReleaseVerificationClaimUseCase,
    DecideVerificationCaseUseCase,
    ApprovalExpiryJob,
    EvidenceRetentionJob,
    LicencePrecheckHandler,
  ],
  exports: [VerificationSubjectRegistry, VerificationQueries, ApprovalEnder],
})
export class VerificationModule {}
