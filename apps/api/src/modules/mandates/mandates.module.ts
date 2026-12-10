import { Module } from '@nestjs/common';
import { MandateCommissionQueries } from './application/commission-terms.queries';
import { JobsModule } from '@/common/jobs/jobs.module';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { OrganizationsModule } from '@/modules/organizations/public';
import { OutboxModule } from '@/modules/outbox/public';
import { PropertiesModule } from '@/modules/properties/public';
import { VerificationModule } from '@/modules/verification/public';
import { EligibilityController, MandatesController } from './api/mandates.controller';
import {
  AuthorityQueries,
  CheckPublishingEligibilityUseCase,
  EligibilityQueries,
} from './application/authority.queries';
import { MandateExpiryJob, MandateNoticeHandler } from './application/mandate-jobs';
import {
  AcceptMandateUseCase,
  GetMandateUseCase,
  GrantMandateUseCase,
  ListMandateVersionsUseCase,
  ListMandatesUseCase,
  ReviseMandateUseCase,
  RevokeMandateUseCase,
} from './application/mandate.use-cases';

/**
 * Authority over property: mandates and the questions later phases ask of
 * them. ORG-016 to ORG-023, INV-D2, INV-D3. Phase 3's publish gate and
 * phase 5's viewing assignment call `EligibilityQueries` through `public.ts`.
 */
@Module({
  imports: [
    AuditModule,
    AuthorizationModule,
    OutboxModule,
    JobsModule,
    OrganizationsModule,
    PropertiesModule,
    VerificationModule,
  ],
  controllers: [MandatesController, EligibilityController],
  providers: [
    GrantMandateUseCase,
    AcceptMandateUseCase,
    ReviseMandateUseCase,
    RevokeMandateUseCase,
    GetMandateUseCase,
    ListMandatesUseCase,
    ListMandateVersionsUseCase,
    AuthorityQueries,
    EligibilityQueries,
    MandateCommissionQueries,
    CheckPublishingEligibilityUseCase,
    MandateExpiryJob,
    MandateNoticeHandler,
  ],
  exports: [AuthorityQueries, EligibilityQueries, MandateCommissionQueries],
})
export class MandatesModule {}
