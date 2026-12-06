import { Module } from '@nestjs/common';
import { JobsModule } from '@/common/jobs/jobs.module';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { FinanceController } from './api/finance.controller';
import { FinanceAlerts } from './application/finance-alerts';
import {
  AcknowledgeFinanceAlertUseCase,
  ConvertCurrencyUseCase,
  GetLedgerPostingUseCase,
  GetTrialBalanceUseCase,
  ListFinanceAlertsUseCase,
  ListLedgerPostingsUseCase,
  ReverseLedgerPostingUseCase,
} from './application/finance.use-cases';
import { Ledger } from './application/ledger';
import { LedgerQueries } from './application/ledger-queries';
import { TrialBalanceJob } from './application/trial-balance.job';

/**
 * The double-entry ledger, the platform's only financial record (ADR-0004,
 * PAY-024 to PAY-031, INV-B6). Other modules post through `Ledger` inside
 * their own transactions and read figures through `LedgerQueries`; nothing
 * outside this module writes a ledger table.
 */
@Module({
  imports: [AuditModule, AuthorizationModule, JobsModule],
  controllers: [FinanceController],
  providers: [
    Ledger,
    LedgerQueries,
    FinanceAlerts,
    TrialBalanceJob,
    GetTrialBalanceUseCase,
    ListLedgerPostingsUseCase,
    GetLedgerPostingUseCase,
    ReverseLedgerPostingUseCase,
    ConvertCurrencyUseCase,
    ListFinanceAlertsUseCase,
    AcknowledgeFinanceAlertUseCase,
  ],
  exports: [Ledger, LedgerQueries, FinanceAlerts],
})
export class LedgerModule {}
