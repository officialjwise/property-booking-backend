import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { ListingsModule } from '@/modules/listings/public';
import { OrganizationsModule } from '@/modules/organizations/public';
import { PropertiesModule } from '@/modules/properties/public';
import { RatesController } from './api/rates.controller';
import {
  GetPublicAvailabilityUseCase,
  GetUnitAvailabilityUseCase,
  StayCalendar,
  UpdateAvailabilityUseCase,
} from './application/availability.use-cases';
import {
  AddCancellationPolicyVersionUseCase,
  CancellationPolicies,
  CreateCancellationPolicyUseCase,
  GetCancellationPolicyUseCase,
  ListCancellationPoliciesUseCase,
} from './application/cancellation-policy.use-cases';
import {
  CreateRatePlanUseCase,
  ExplainNightUseCase,
  GetRatePlanUseCase,
  ListRatePlansUseCase,
  RatePlans,
  UpdateRatePlanUseCase,
} from './application/rate-plan.use-cases';
import { StayUnits } from './application/rate-support';
import { ShortStayBookability } from './application/short-stay-bookability';
import { StayCheck, StayPricer } from './application/stay-pricer';
import { StaySearch } from './application/stay-search';
import {
  CreateTaxRuleUseCase,
  ListTaxRulesUseCase,
  RetireTaxRuleUseCase,
  TaxRules,
} from './application/tax-rule.use-cases';

/**
 * Rates and availability (RATE-001 to RATE-034): what a unit's nights cost,
 * which can be had, and the cancellation policies they are sold under. The
 * bookings module prices and checks stays through `StayPricer` and
 * `StayCheck`; inventory itself is consumed only by allocation rows, under
 * the database's constraints (RATE-020, INV-A).
 */
@Module({
  imports: [
    AuditModule,
    AuthorizationModule,
    OrganizationsModule,
    PropertiesModule,
    ListingsModule,
  ],
  controllers: [RatesController],
  providers: [
    StayUnits,
    CancellationPolicies,
    RatePlans,
    TaxRules,
    StayCalendar,
    StayPricer,
    StayCheck,
    StaySearch,
    ShortStayBookability,
    CreateCancellationPolicyUseCase,
    AddCancellationPolicyVersionUseCase,
    GetCancellationPolicyUseCase,
    ListCancellationPoliciesUseCase,
    CreateRatePlanUseCase,
    UpdateRatePlanUseCase,
    GetRatePlanUseCase,
    ListRatePlansUseCase,
    ExplainNightUseCase,
    CreateTaxRuleUseCase,
    RetireTaxRuleUseCase,
    ListTaxRulesUseCase,
    UpdateAvailabilityUseCase,
    GetUnitAvailabilityUseCase,
    GetPublicAvailabilityUseCase,
  ],
  exports: [StayUnits, StayPricer, StayCheck, StayCalendar, StaySearch],
})
export class RatesModule {}
