import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  PlatformRole,
  type AdCampaignBillView,
  type AdCampaignView,
  type AdClickResult,
  type AdPlacementCatalogue,
  type AdPlacementRateView,
  type CursorPage,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { RequestViewerOf, type RequestViewer } from '@/common/http/viewer.decorator';
import { IdempotentRoute } from '@/common/idempotency/idempotent.decorator';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { SearchRateLimit } from '@/common/throttling/search-rate-limit';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, Public, Roles, type UserSubject } from '@/modules/authorization/public';
import {
  ChangeAdCampaignUseCase,
  CreateAdCampaignUseCase,
  GetAdCampaignUseCase,
  ListAdCampaignBillsUseCase,
  ListAdCampaignsUseCase,
} from '../application/ad-campaigns.use-cases';
import { AdDelivery } from '../application/ad-delivery';
import {
  CreateAdPlacementRateUseCase,
  GetAdPlacementCatalogueUseCase,
} from '../application/ad-placements.use-cases';
import {
  AdCampaignBillPageDto,
  AdCampaignPageDto,
  AdCampaignsQueryDto,
  AdCampaignViewDto,
  AdClickRequestDto,
  AdClickResultDto,
  AdPlacementCatalogueDto,
  AdPlacementRateViewDto,
  ChangeAdCampaignRequestDto,
  CreateAdCampaignRequestDto,
  CreateAdPlacementRateRequestDto,
} from './advertising.dto';
import { presentBill, presentCampaign, presentCatalogue, presentRate } from './presenters';

const EDIT_ERRORS = [
  [403, 'A member who is not an administrator, or while impersonating'],
  [404, 'No such organization or campaign, or not one you belong to'],
  [409, 'ORGANIZATION_STATE_INVALID: the organization is not active'],
] as const;

/**
 * The placements on sale, and clicks on promoted results. Public: what a
 * slot costs is not a secret, and a click is counted for whoever made it.
 */
@ApiTags('Advertising')
@Public()
@Controller()
export class AdvertisingPublicController {
  constructor(
    private readonly catalogue: GetAdPlacementCatalogueUseCase,
    private readonly delivery: AdDelivery,
  ) {}

  @Get('ad-placements')
  @ApiOperation({
    summary: 'The advertising placements, their maxima and their prices',
    description:
      'Public. Each slot, the route that serves it and the most promoted results one response carries; and ' +
      'the fixed price in force for each slot, charge unit and currency priced. There is no auction.',
  })
  @ApiOkResponse({ type: AdPlacementCatalogueDto })
  async placements(): Promise<AdPlacementCatalogue> {
    return presentCatalogue(await this.catalogue.execute());
  }

  @Post('ad-clicks')
  @HttpCode(HttpStatus.CREATED)
  @SearchRateLimit()
  @ApiOperation({
    summary: 'Record a click on a promoted result',
    description:
      'Public. Send the clickToken a promoted result carried when the result is opened. Counted once per ' +
      'impression, never for an automated client, and charged when the campaign buys clicks and can still pay ' +
      'for one. The answer says whether it was counted; it never says why not.',
  })
  @ApiCreatedResponse({ type: AdClickResultDto })
  @ApiErrors(
    [422, 'VALIDATION_FAILED: a clickToken this API did not issue'],
    [429, 'Too many requests from this address in the window'],
  )
  async click(
    @Body() body: AdClickRequestDto,
    @RequestViewerOf() viewer: RequestViewer,
  ): Promise<AdClickResult> {
    return { counted: await this.delivery.recordClick(body.clickToken, viewer) };
  }
}

const STAFF_REFUSALS = [
  403,
  'FORBIDDEN without the platform administrator role, or when impersonating; MFA_ENROLMENT_REQUIRED when the role is held but this session is not multi-factor',
] as const;

/** The rate card, priced by platform administrators. ADS-009, ADS-010. */
@ApiTags('Administration')
@ApiSession()
@Roles(PlatformRole.Administrator)
@Controller('admin/ad-placement-rates')
export class AdPlacementRatesController {
  constructor(private readonly createRate: CreateAdPlacementRateUseCase) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Price a placement from an instant',
    description:
      'Platform administrators, in person. A fixed price per unit for one placement, charge unit and currency, ' +
      'for campaigns created from effectiveFrom, which is never in the past. A campaign keeps the price it was ' +
      'created with. Never changed: a new price is a new rate.',
  })
  @ApiCreatedResponse({ type: AdPlacementRateViewDto })
  @ApiErrors(
    STAFF_REFUSALS,
    [409, 'CONFLICT: that placement, unit and currency already has a price from that instant'],
    [422, 'VALIDATION_FAILED: a malformed body, an unknown currency, or effectiveFrom in the past'],
  )
  async create(
    @CurrentUser() subject: UserSubject,
    @Body() body: CreateAdPlacementRateRequestDto,
  ): Promise<AdPlacementRateView> {
    return presentRate(
      await this.createRate.execute(subject, {
        placement: body.placement,
        chargeUnit: body.chargeUnit,
        priceMinor: body.price.amountMinor,
        currency: body.price.currency,
        effectiveFrom: new Date(body.effectiveFrom),
        reason: body.reason,
      }),
    );
  }
}

/**
 * An organization's campaigns: what it promotes, where, on what budget, and
 * what that delivered. Its own and nobody else's (ADS-016).
 */
@ApiTags('Advertising')
@ApiSession()
@Controller('organizations/:organizationId/ad-campaigns')
export class AdCampaignsController {
  constructor(
    private readonly create: CreateAdCampaignUseCase,
    private readonly list: ListAdCampaignsUseCase,
    private readonly getCampaign: GetAdCampaignUseCase,
    private readonly change: ChangeAdCampaignUseCase,
    private readonly bills: ListAdCampaignBillsUseCase,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @IdempotentRoute()
  @ApiOperation({
    summary: 'Start a campaign promoting one of the organization’s listings',
    description:
      'Administrators, in person. The listing must be the organization’s and public now. Each placement is ' +
      'priced from the rate card for the objective’s unit and the budget’s currency, and keeps that price. The ' +
      'budget is a hard cap: delivery stops when what is left cannot pay for one more unit. Delivery also stops, ' +
      'by itself, while the listing is not public: withdrawn, taken down, its organization not active, or not ' +
      'in standing for its listing fee; it resumes when the listing is public again. Advertising is billed after ' +
      'delivery through the payment provider, so a campaign cannot be started while collection is off.',
  })
  @ApiCreatedResponse({ type: AdCampaignViewDto })
  @ApiErrors(
    ...EDIT_ERRORS,
    [409, 'ADVERTISING_BILLING_OFF: payment collection is switched off'],
    [409, 'LISTING_STATE_INVALID: the listing is not public now'],
    [
      422,
      'AD_TARGETING_PROHIBITED: targeting names a protected attribute, an inference or a person’s location',
    ],
    [422, 'AD_PRICING_MODEL_UNAVAILABLE: an auction was asked for; there is none'],
    [422, 'AD_PLACEMENT_NOT_PRICED: a placement has no price in that unit and currency'],
    [422, 'VALIDATION_FAILED'],
  )
  async start(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Body() body: CreateAdCampaignRequestDto,
  ): Promise<AdCampaignView> {
    return presentCampaign(
      await this.create.execute(subject, organizationId, {
        listingId: body.listingId,
        name: body.name,
        objective: body.objective,
        placements: body.placements,
        pricingModel: body.pricingModel,
        budgetMinor: body.budget.amountMinor,
        currency: body.budget.currency,
        startsAt: new Date(body.startsAt),
        endsAt: new Date(body.endsAt),
        targeting: body.targeting,
      }),
    );
  }

  @Get()
  @ApiOperation({
    summary: 'The organization’s campaigns, newest first',
    description:
      'Members, and platform administrators, finance and support. Each with whether it is delivering now and ' +
      'every reason it is not, and what it has delivered, spent and been billed. Filter by state, several at ' +
      'once.',
  })
  @ApiOkResponse({ type: AdCampaignPageDto })
  @ApiErrors(
    [404, 'No such organization, or not one you may see'],
    [422, 'An unknown state, or a malformed cursor or limit'],
  )
  async index(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Query() query: AdCampaignsQueryDto,
  ): Promise<CursorPage<AdCampaignView>> {
    const page = await this.list.execute(subject, organizationId, query);
    return { items: page.items.map(presentCampaign), pageInfo: page.pageInfo };
  }

  @Get(':campaignId')
  @ApiOperation({ summary: 'One campaign, with its delivery and performance' })
  @ApiOkResponse({ type: AdCampaignViewDto })
  @ApiErrors([404, 'No such campaign, or not one you may see'], [422, 'An id is not a UUID'])
  async show(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Param('campaignId', uuidParam('campaignId')) campaignId: string,
  ): Promise<AdCampaignView> {
    return presentCampaign(await this.getCampaign.execute(subject, organizationId, campaignId));
  }

  @Patch(':campaignId')
  @IdempotentRoute()
  @ApiOperation({
    summary: 'Pause, resume or end a campaign, rename it, or change its budget',
    description:
      'Administrators, in person. The budget is never set below what the campaign has spent. An ended ' +
      'campaign never changes. Its placements, prices, listing, targeting and schedule are fixed.',
  })
  @ApiOkResponse({ type: AdCampaignViewDto })
  @ApiErrors(
    ...EDIT_ERRORS,
    [409, 'STALE_VERSION: changed since it was read'],
    [409, 'AD_CAMPAIGN_STATE_INVALID: the campaign has ended'],
    [409, 'AD_BUDGET_BELOW_SPEND: the budget would be below what is spent'],
    [422, 'VALIDATION_FAILED: nothing to change, or a malformed body'],
  )
  async update(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Param('campaignId', uuidParam('campaignId')) campaignId: string,
    @Body() body: ChangeAdCampaignRequestDto,
  ): Promise<AdCampaignView> {
    return presentCampaign(
      await this.change.execute(subject, organizationId, campaignId, {
        version: body.version,
        ...(body.state !== undefined ? { state: body.state } : {}),
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.budgetMinor !== undefined ? { budgetMinor: body.budgetMinor } : {}),
      }),
    );
  }

  @Get(':campaignId/bills')
  @ApiOperation({
    summary: 'What the campaign has been billed, newest first',
    description:
      'Each bill is a day’s charged deliveries or more, posted to the ledger as advertising_billed. Collection ' +
      'is through the payment provider.',
  })
  @ApiOkResponse({ type: AdCampaignBillPageDto })
  @ApiErrors(
    [404, 'No such campaign, or not one you may see'],
    [422, 'A malformed id, cursor or limit'],
  )
  async billsOf(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Param('campaignId', uuidParam('campaignId')) campaignId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<AdCampaignBillView>> {
    const page = await this.bills.execute(subject, organizationId, campaignId, query);
    return { items: page.items.map(presentBill), pageInfo: page.pageInfo };
  }
}
