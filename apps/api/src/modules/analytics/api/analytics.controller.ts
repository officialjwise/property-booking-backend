import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  OrganizationAnalyticsView,
  PlatformRevenueView,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, type UserSubject } from '@/modules/authorization/public';
import {
  GetOrganizationAnalyticsUseCase,
  GetPlatformRevenueUseCase,
} from '../application/analytics.use-cases';
import {
  AnalyticsPeriodQueryDto,
  OrganizationAnalyticsViewDto,
  PlatformRevenueViewDto,
} from './analytics.dto';

const INVALID = [
  422,
  'VALIDATION_FAILED: from or until is not a calendar date, until is not after from, or the period is over 366 days',
] as const;

@ApiTags('Analytics')
@Controller()
export class AnalyticsController {
  constructor(
    private readonly organizationAnalytics: GetOrganizationAnalyticsUseCase,
    private readonly platformRevenue: GetPlatformRevenueUseCase,
  ) {}

  @Get('organizations/:organizationId/analytics')
  @ApiSession()
  @ApiOperation({
    summary: 'The organization’s own figures for a period',
    description:
      'ANL-007, ANL-008, ANL-012, ANL-014, ANL-019: the organization’s administrators only. Each figure is one ' +
      'metric of one transaction type, and every metric’s written definition is served beside it. Counts ' +
      'never add stages together, and a conversion is from one named stage to the next, within one ' +
      'transaction type. Conversions need the advanced analytics depth of a plan; at the basic depth they ' +
      'are listed in `withheld` with the reason and the route to a plan that shows them. Figures come from ' +
      'analytics events derived from committed domain events, never from another organization’s.',
  })
  @ApiOkResponse({ type: OrganizationAnalyticsViewDto })
  @ApiErrors(INVALID, [404, 'NOT_FOUND: no such organization, or not yours to see'])
  async organization(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Query() query: AnalyticsPeriodQueryDto,
  ): Promise<OrganizationAnalyticsView> {
    return this.organizationAnalytics.execute(subject, organizationId, query);
  }

  @Get('admin/analytics/revenue')
  @ApiSession()
  @ApiOperation({
    summary: 'The platform’s revenue for a period, from the ledger',
    description:
      'ANL-009, ANL-010: platform administrators and finance. One figure per currency and per kind of ' +
      'payment (listing fees, subscriptions, advertising), net of reversals, read from the ledger’s ' +
      'platform revenue account. Never summed across currencies.',
  })
  @ApiOkResponse({ type: PlatformRevenueViewDto })
  @ApiErrors(INVALID, [403, 'FORBIDDEN for anyone but a platform administrator or finance'])
  async revenue(
    @CurrentUser() subject: UserSubject,
    @Query() query: AnalyticsPeriodQueryDto,
  ): Promise<PlatformRevenueView> {
    return this.platformRevenue.execute(subject, query);
  }
}
