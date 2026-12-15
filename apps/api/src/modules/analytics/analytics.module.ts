import { Module } from '@nestjs/common';
import { AuthorizationModule } from '@/modules/authorization/public';
import { FeesModule } from '@/modules/fees/public';
import { LedgerModule } from '@/modules/ledger/public';
import { OutboxModule } from '@/modules/outbox/public';
import { AnalyticsController } from './api/analytics.controller';
import { AnalyticsRecorder } from './application/analytics-recorder';
import {
  GetOrganizationAnalyticsUseCase,
  GetPlatformRevenueUseCase,
} from './application/analytics.use-cases';

/**
 * Analytics (ANL-001 to ANL-012): events of a closed taxonomy derived from
 * committed domain events, and metrics with written definitions, computed
 * from those events and, for money, from the ledger. Nothing is sent to a
 * third party (ANL-024).
 */
@Module({
  imports: [AuthorizationModule, FeesModule, LedgerModule, OutboxModule],
  controllers: [AnalyticsController],
  providers: [AnalyticsRecorder, GetOrganizationAnalyticsUseCase, GetPlatformRevenueUseCase],
})
export class AnalyticsModule {}
