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
  ImpersonationsController,
  SupportCaseImpersonationController,
} from './api/impersonation.controller';
import {
  EndImpersonationUseCase,
  GetImpersonationConsentUseCase,
  GrantImpersonationConsentUseCase,
  StartImpersonationUseCase,
  SupportImpersonationGrounds,
  WithdrawImpersonationConsentUseCase,
} from './application/impersonation';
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
 * reservation is). Identity reads it once, through the resolver this module
 * contributes: whether an impersonation still stands (ADM-025).
 */
@Module({
  imports: [AuditModule, AuthorizationModule, BookingsModule, IdentityModule],
  controllers: [
    SupportCasesController,
    MySupportCasesController,
    AdminSupportCasesController,
    SupportCaseImpersonationController,
    ImpersonationsController,
  ],
  providers: [
    OpenSupportCaseUseCase,
    GetSupportCaseUseCase,
    ListMySupportCasesUseCase,
    ListSupportCasesUseCase,
    UpdateSupportCaseUseCase,
    WriteSupportCaseEntryUseCase,
    ListSupportCaseEntriesUseCase,
    GrantImpersonationConsentUseCase,
    GetImpersonationConsentUseCase,
    WithdrawImpersonationConsentUseCase,
    StartImpersonationUseCase,
    EndImpersonationUseCase,
    SupportImpersonationGrounds,
  ],
})
export class SupportModule {}
