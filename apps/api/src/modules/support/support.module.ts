import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { BookingsModule } from '@/modules/bookings/public';
import { IdentityModule } from '@/modules/identity/public';
import {
  AdminSupportCasesController,
  MySupportCasesController,
  SupportCasesController,
} from './api/support-cases.controller';
import {
  GetSupportCaseUseCase,
  ListMySupportCasesUseCase,
  ListSupportCaseEntriesUseCase,
  ListSupportCasesUseCase,
  OpenSupportCaseUseCase,
  UpdateSupportCaseUseCase,
  WriteSupportCaseEntryUseCase,
} from './application/support-cases';

/**
 * Support cases. ADM-024, and the appeal route of ADM-022.
 *
 * It reads identity (whose a warning is, who is staff) and bookings (whose a
 * reservation is), and nothing reads it.
 */
@Module({
  imports: [AuditModule, AuthorizationModule, BookingsModule, IdentityModule],
  controllers: [SupportCasesController, MySupportCasesController, AdminSupportCasesController],
  providers: [
    OpenSupportCaseUseCase,
    GetSupportCaseUseCase,
    ListMySupportCasesUseCase,
    ListSupportCasesUseCase,
    UpdateSupportCaseUseCase,
    WriteSupportCaseEntryUseCase,
    ListSupportCaseEntriesUseCase,
  ],
})
export class SupportModule {}
