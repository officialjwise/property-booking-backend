import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  CancellationPolicyView,
  CursorPage,
  NightResolutionView,
  PublicAvailabilityView,
  RatePlanView,
  TaxRuleView,
  UnitAvailabilityView,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { IdempotentRoute } from '@/common/idempotency/idempotent.decorator';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, Public, type UserSubject } from '@/modules/authorization/public';
import {
  GetPublicAvailabilityUseCase,
  GetUnitAvailabilityUseCase,
  UpdateAvailabilityUseCase,
} from '../application/availability.use-cases';
import {
  AddCancellationPolicyVersionUseCase,
  CreateCancellationPolicyUseCase,
  GetCancellationPolicyUseCase,
  ListCancellationPoliciesUseCase,
} from '../application/cancellation-policy.use-cases';
import {
  CreateRatePlanUseCase,
  ExplainNightUseCase,
  GetRatePlanUseCase,
  ListRatePlansUseCase,
  UpdateRatePlanUseCase,
} from '../application/rate-plan.use-cases';
import {
  CreateTaxRuleUseCase,
  ListTaxRulesUseCase,
  RetireTaxRuleUseCase,
} from '../application/tax-rule.use-cases';
import {
  presentNight,
  presentPage,
  presentPolicy,
  presentPublicAvailability,
  presentRatePlan,
  presentTaxRule,
  presentUnitAvailability,
} from './presenters';
import {
  CancellationPolicyPageDto,
  CancellationPolicyViewDto,
  CreateCancellationPolicyRequestDto,
  CreateCancellationPolicyVersionRequestDto,
  CreateRatePlanRequestDto,
  CreateTaxRuleRequestDto,
  DateRangeQueryDto,
  NightResolutionViewDto,
  PublicAvailabilityViewDto,
  RatePlanPageDto,
  RatePlanViewDto,
  RetireTaxRuleRequestDto,
  TaxRuleListQueryDto,
  TaxRulePageDto,
  TaxRuleViewDto,
  UnitAvailabilityViewDto,
  UpdateAvailabilityRequestDto,
  UpdateRatePlanRequestDto,
} from './rates.dto';

const POLICY_CONCEALED = [404, 'No such cancellation policy, or not yours to see'] as const;
const PLAN_CONCEALED = [404, 'No such rate plan, or not yours to see'] as const;
const UNIT_CONCEALED = [404, 'No such unit, or not yours to see'] as const;
const INVALID = [422, 'VALIDATION_FAILED'] as const;

/**
 * Rates, cancellation policies, taxes and availability: what a unit's nights
 * cost and which can be had (RATE-001 to RATE-034, BOOK-007, BOOK-008).
 */
@ApiTags('Rates and availability')
@Controller()
export class RatesController {
  constructor(
    private readonly createPolicy: CreateCancellationPolicyUseCase,
    private readonly addPolicyVersion: AddCancellationPolicyVersionUseCase,
    private readonly getPolicy: GetCancellationPolicyUseCase,
    private readonly listPolicies: ListCancellationPoliciesUseCase,
    private readonly createPlan: CreateRatePlanUseCase,
    private readonly updatePlan: UpdateRatePlanUseCase,
    private readonly getPlan: GetRatePlanUseCase,
    private readonly listPlans: ListRatePlansUseCase,
    private readonly explainNight: ExplainNightUseCase,
    private readonly createTaxRule: CreateTaxRuleUseCase,
    private readonly retireTaxRule: RetireTaxRuleUseCase,
    private readonly listTaxRules: ListTaxRulesUseCase,
    private readonly updateAvailability: UpdateAvailabilityUseCase,
    private readonly unitAvailability: GetUnitAvailabilityUseCase,
    private readonly publicAvailability: GetPublicAvailabilityUseCase,
  ) {}

  @Post('organizations/:organizationId/cancellation-policies')
  @ApiSession()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create a cancellation policy',
    description:
      'By an organization administrator. Its words and refund tiers are version 1. A change is a new ' +
      'version, and every booking keeps the version it was sold under (BOOK-007, BOOK-008).',
  })
  @ApiCreatedResponse({ type: CancellationPolicyViewDto })
  @ApiErrors([404, 'No such organization, or not yours'], INVALID)
  async createCancellationPolicy(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Body() body: CreateCancellationPolicyRequestDto,
  ): Promise<CancellationPolicyView> {
    return presentPolicy(await this.createPolicy.execute(subject, organizationId, body));
  }

  @Get('organizations/:organizationId/cancellation-policies')
  @ApiSession()
  @ApiOperation({ summary: 'An organization’s cancellation policies, each at its latest version' })
  @ApiOkResponse({ type: CancellationPolicyPageDto })
  @ApiErrors([404, 'No such organization, or not yours'], INVALID)
  async listCancellationPolicies(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<CancellationPolicyView>> {
    return presentPage(
      await this.listPolicies.execute(subject, organizationId, query),
      presentPolicy,
    );
  }

  @Get('cancellation-policies/:policyId')
  @ApiSession()
  @ApiOperation({ summary: 'A cancellation policy at its latest version' })
  @ApiOkResponse({ type: CancellationPolicyViewDto })
  @ApiErrors(POLICY_CONCEALED)
  async getCancellationPolicy(
    @CurrentUser() subject: UserSubject,
    @Param('policyId', uuidParam('policyId')) policyId: string,
  ): Promise<CancellationPolicyView> {
    return presentPolicy(await this.getPolicy.execute(subject, policyId));
  }

  @Post('cancellation-policies/:policyId/versions')
  @ApiSession()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Change a cancellation policy',
    description:
      'Makes the next version. Rate plans quote it from now on; bookings already made keep theirs.',
  })
  @ApiCreatedResponse({ type: CancellationPolicyViewDto })
  @ApiErrors(
    POLICY_CONCEALED,
    [409, 'CONFLICT when another version was added at the same moment'],
    INVALID,
  )
  async addCancellationPolicyVersion(
    @CurrentUser() subject: UserSubject,
    @Param('policyId', uuidParam('policyId')) policyId: string,
    @Body() body: CreateCancellationPolicyVersionRequestDto,
  ): Promise<CancellationPolicyView> {
    return presentPolicy(await this.addPolicyVersion.execute(subject, policyId, body));
  }

  @Post('units/:unitId/rate-plans')
  @ApiSession()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create a rate plan for a unit',
    description:
      'By an organization administrator. Amounts are integer minor units. One active plan prices any ' +
      'night: a plan whose dates overlap another active plan is refused (RATE-002).',
  })
  @ApiCreatedResponse({ type: RatePlanViewDto })
  @ApiErrors(
    UNIT_CONCEALED,
    [409, 'CONFLICT when another active plan prices some of those nights, or the unit is archived'],
    INVALID,
  )
  async createRatePlan(
    @CurrentUser() subject: UserSubject,
    @Param('unitId', uuidParam('unitId')) unitId: string,
    @Body() body: CreateRatePlanRequestDto,
  ): Promise<RatePlanView> {
    return presentRatePlan(
      await this.createPlan.execute(subject, unitId, {
        ...body,
        activeUntil: body.activeUntil ?? null,
        overrides: body.overrides.map((override) => ({
          ...override,
          weekdays: override.weekdays ?? null,
        })),
        charges: body.charges.map((charge) => ({
          ...charge,
          amountMinor: charge.amountMinor ?? null,
          basisPoints: charge.basisPoints ?? null,
        })),
      }),
    );
  }

  @Get('units/:unitId/rate-plans')
  @ApiSession()
  @ApiOperation({ summary: 'A unit’s rate plans, newest first' })
  @ApiOkResponse({ type: RatePlanPageDto })
  @ApiErrors(UNIT_CONCEALED, INVALID)
  async listRatePlans(
    @CurrentUser() subject: UserSubject,
    @Param('unitId', uuidParam('unitId')) unitId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<RatePlanView>> {
    return presentPage(await this.listPlans.execute(subject, unitId, query), presentRatePlan);
  }

  @Get('rate-plans/:ratePlanId')
  @ApiSession()
  @ApiOperation({ summary: 'A rate plan' })
  @ApiOkResponse({ type: RatePlanViewDto })
  @ApiErrors(PLAN_CONCEALED)
  async getRatePlan(
    @CurrentUser() subject: UserSubject,
    @Param('ratePlanId', uuidParam('ratePlanId')) ratePlanId: string,
  ): Promise<RatePlanView> {
    return presentRatePlan(await this.getPlan.execute(subject, ratePlanId));
  }

  @Patch('rate-plans/:ratePlanId')
  @ApiSession()
  @ApiOperation({
    summary: 'Change or retire a rate plan',
    description:
      'Against the version you read. The change is the next version; quotes, holds and bookings ' +
      'already made keep the prices they were given (RATE-007).',
  })
  @ApiOkResponse({ type: RatePlanViewDto })
  @ApiErrors(
    PLAN_CONCEALED,
    [409, 'STALE_VERSION; CONFLICT for a retired plan or one that would overlap another'],
    INVALID,
  )
  async updateRatePlan(
    @CurrentUser() subject: UserSubject,
    @Param('ratePlanId', uuidParam('ratePlanId')) ratePlanId: string,
    @Body() body: UpdateRatePlanRequestDto,
  ): Promise<RatePlanView> {
    return presentRatePlan(
      await this.updatePlan.execute(subject, ratePlanId, {
        ...body,
        ...(body.overrides
          ? {
              overrides: body.overrides.map((override) => ({
                ...override,
                weekdays: override.weekdays ?? null,
              })),
            }
          : {}),
        ...(body.charges
          ? {
              charges: body.charges.map((charge) => ({
                ...charge,
                amountMinor: charge.amountMinor ?? null,
                basisPoints: charge.basisPoints ?? null,
              })),
            }
          : {}),
      }),
    );
  }

  @Get('rate-plans/:ratePlanId/nights/:date')
  @ApiSession()
  @ApiOperation({
    summary: 'Why a night costs what it does',
    description:
      'How the plan resolves one local date: every override, whether it covered the night, which one ' +
      'won, and the precedence rule that decided (RATE-005, RATE-006).',
  })
  @ApiOkResponse({ type: NightResolutionViewDto })
  @ApiErrors(PLAN_CONCEALED, INVALID)
  async explainRatePlanNight(
    @CurrentUser() subject: UserSubject,
    @Param('ratePlanId', uuidParam('ratePlanId')) ratePlanId: string,
    @Param('date') date: string,
  ): Promise<NightResolutionView> {
    const { plan, night } = await this.explainNight.execute(subject, ratePlanId, date);
    return presentNight(plan, night);
  }

  @Post('tax-rules')
  @ApiSession()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Add a tax on stays',
    description:
      'By a platform administrator or finance operator. Applies to stays arriving in the property’s ' +
      'country from its start date, inclusive or added on top, itemised apart from host fees (RATE-011).',
  })
  @ApiCreatedResponse({ type: TaxRuleViewDto })
  @ApiErrors([403, 'FORBIDDEN'], INVALID)
  async createTaxRuleRoute(
    @CurrentUser() subject: UserSubject,
    @Body() body: CreateTaxRuleRequestDto,
  ): Promise<TaxRuleView> {
    return presentTaxRule(
      await this.createTaxRule.execute(subject, { ...body, activeUntil: body.activeUntil ?? null }),
    );
  }

  @Get('tax-rules')
  @ApiSession()
  @ApiOperation({ summary: 'Taxes on stays, newest first' })
  @ApiOkResponse({ type: TaxRulePageDto })
  @ApiErrors([403, 'FORBIDDEN'], INVALID)
  async listTaxRulesRoute(
    @CurrentUser() subject: UserSubject,
    @Query() query: TaxRuleListQueryDto,
  ): Promise<CursorPage<TaxRuleView>> {
    return presentPage(await this.listTaxRules.execute(subject, query), presentTaxRule);
  }

  @Post('tax-rules/:taxRuleId/retirements')
  @ApiSession()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'End a tax',
    description: 'Gives the rule an end date, once. Prices already given keep it.',
  })
  @ApiCreatedResponse({ type: TaxRuleViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN'],
    [404, 'No such tax rule'],
    [409, 'CONFLICT when it already ends'],
    INVALID,
  )
  async retireTaxRuleRoute(
    @CurrentUser() subject: UserSubject,
    @Param('taxRuleId', uuidParam('taxRuleId')) taxRuleId: string,
    @Body() body: RetireTaxRuleRequestDto,
  ): Promise<TaxRuleView> {
    return presentTaxRule(await this.retireTaxRule.execute(subject, taxRuleId, body));
  }

  @Put('units/:unitId/availability')
  @ApiSession()
  @IdempotentRoute()
  @ApiOperation({
    summary: 'Open or close a range of dates',
    description:
      'Every date from `from` up to `until`, all or none (RATE-019), with its restrictions. Opening ' +
      'brings each date’s capacity to the unit’s and never offers what is already allocated (RATE-017); ' +
      'closing sells nothing more and keeps what is booked.',
  })
  @ApiOkResponse({ type: UnitAvailabilityViewDto })
  @ApiErrors(
    UNIT_CONCEALED,
    [409, 'CAPACITY_EXCEEDED when a date has more allocated than the unit now holds'],
    [422, 'VALIDATION_FAILED; OUTSIDE_BOOKABLE_HORIZON'],
  )
  async updateUnitAvailability(
    @CurrentUser() subject: UserSubject,
    @Param('unitId', uuidParam('unitId')) unitId: string,
    @Body() body: UpdateAvailabilityRequestDto,
  ): Promise<UnitAvailabilityView> {
    return presentUnitAvailability(
      await this.updateAvailability.execute(subject, unitId, {
        ...body,
        minStay: body.minStay ?? null,
        maxStay: body.maxStay ?? null,
      }),
    );
  }

  @Get('units/:unitId/availability')
  @ApiSession()
  @ApiOperation({
    summary: 'A unit’s calendar',
    description:
      'Every date in the range, with what is left to sell. An unmaintained date is not offered.',
  })
  @ApiOkResponse({ type: UnitAvailabilityViewDto })
  @ApiErrors(UNIT_CONCEALED, INVALID)
  async getUnitAvailability(
    @CurrentUser() subject: UserSubject,
    @Param('unitId', uuidParam('unitId')) unitId: string,
    @Query() query: DateRangeQueryDto,
  ): Promise<UnitAvailabilityView> {
    return presentUnitAvailability(await this.unitAvailability.execute(subject, unitId, query));
  }

  @Get('published-listings/:listingId/availability')
  @Public()
  @ApiOperation({
    summary: 'Which nights of a published short stay can be had',
    description:
      'Public. Available or not, never why: a host’s block and a sold night look the same (RATE-018). ' +
      'This is a guide; a hold is the only promise of a night (RATE-021).',
  })
  @ApiOkResponse({ type: PublicAvailabilityViewDto })
  @ApiErrors([404, 'No such published short stay'], INVALID)
  async getPublicAvailability(
    @Param('listingId', uuidParam('listingId')) listingId: string,
    @Query() query: DateRangeQueryDto,
  ): Promise<PublicAvailabilityView> {
    return presentPublicAvailability(await this.publicAvailability.execute(listingId, query));
  }
}
