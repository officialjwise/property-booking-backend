import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  Header,
  type CursorPage,
  type OrganizationEntitlementsView,
  type SubscriptionInvoiceView,
  type SubscriptionPlanVersionView,
  type SubscriptionPlanView,
  type SubscriptionView,
} from '@officialjwise/property-booking-contracts';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { IdempotentRoute } from '@/common/idempotency/idempotent.decorator';
import { uuidParam } from '@/common/validation/uuid.pipe';
import {
  CurrentUser,
  Public,
  RequireStepUp,
  type UserSubject,
} from '@/modules/authorization/public';
import { PaySubscriptionInSandboxUseCase } from '../application/subscriptions/subscription-payments';
import {
  CreateSubscriptionPlanUseCase,
  ListSubscriptionPlansUseCase,
  PublishSubscriptionPlanVersionUseCase,
} from '../application/subscriptions/subscription-plans.use-cases';
import {
  ChangeSubscriptionUseCase,
  GetEntitlementsUseCase,
  GetSubscriptionInvoiceUseCase,
  GetSubscriptionUseCase,
  ListSubscriptionInvoicesUseCase,
  SubscribeUseCase,
} from '../application/subscriptions/subscriptions.use-cases';
import {
  presentEntitlements,
  presentPlan,
  presentPlanVersion,
  presentSubscription,
  presentSubscriptionInvoice,
} from './subscription-presenters';
import {
  ChangeSubscriptionRequestDto,
  CreateSubscriptionPlanRequestDto,
  OrganizationEntitlementsViewDto,
  PublishSubscriptionPlanVersionRequestDto,
  SandboxSubscriptionPaymentRequestDto,
  SubscribeRequestDto,
  SubscriptionInvoicePageDto,
  SubscriptionInvoiceViewDto,
  SubscriptionPlanPageDto,
  SubscriptionPlanVersionViewDto,
  SubscriptionPlanViewDto,
  SubscriptionViewDto,
} from './subscriptions.dto';

const INVALID = [422, 'VALIDATION_FAILED'] as const;
const ORGANIZATION_CONCEALED = [
  404,
  'NOT_FOUND: no such organization, or not yours to see',
] as const;
const INVOICE_CONCEALED = [404, 'NOT_FOUND: no such invoice, or not yours to see'] as const;
const ADMIN_IN_PERSON = [
  403,
  'FORBIDDEN for anyone but a platform administrator in person; STEP_UP_REQUIRED when the last re-authentication is more than five minutes old',
] as const;
const BILLING_OFF = [409, 'SUBSCRIPTION_BILLING_OFF while fee collection is switched off'] as const;

/**
 * The plan catalogue (ADS-020, ADS-025, ADS-026). Anyone reads the plans on
 * offer and their terms; a platform administrator, in person, adds to it.
 */
@ApiTags('Subscriptions')
@Controller()
export class SubscriptionPlansController {
  constructor(
    private readonly listPlans: ListSubscriptionPlansUseCase,
    private readonly createPlan: CreateSubscriptionPlanUseCase,
    private readonly publishVersion: PublishSubscriptionPlanVersionUseCase,
  ) {}

  @Get('subscription-plans')
  @Public()
  @ApiOperation({
    summary: 'The subscription plans on offer, with their terms',
    description:
      'ADS-020, ADS-025: public, so the terms are seen before purchase. Each plan with a version on offer ' +
      'now, newest plan first, with those versions: a monthly price in the platform’s billing currency, ' +
      'the entitlements it grants, its trial and its terms. A plan grants capability: promoted ' +
      'placement, analytics depth, partner feed access and staff seats. It never grants, limits or ' +
      'meters a number of listings, which are billed per listing by the listing fee.',
  })
  @ApiOkResponse({ type: SubscriptionPlanPageDto })
  @ApiErrors(INVALID)
  async list(@Query() query: CursorPageQueryDto): Promise<CursorPage<SubscriptionPlanView>> {
    const page = await this.listPlans.execute(query);
    return { items: page.items.map(presentPlan), pageInfo: page.pageInfo };
  }

  @Post('admin/subscription-plans')
  @ApiSession()
  @HttpCode(HttpStatus.CREATED)
  @RequireStepUp()
  @IdempotentRoute()
  @ApiOperation({
    summary: 'Create a subscription plan',
    description:
      'A code and a name. What it costs and grants is its versions’. Never changed or deleted, and its code ' +
      'never reused. Audited.',
  })
  @ApiCreatedResponse({ type: SubscriptionPlanViewDto })
  @ApiErrors(ADMIN_IN_PERSON, [409, 'CONFLICT when the code is taken'], INVALID)
  async create(
    @CurrentUser() subject: UserSubject,
    @Body() body: CreateSubscriptionPlanRequestDto,
  ): Promise<SubscriptionPlanView> {
    return presentPlan({ plan: await this.createPlan.execute(subject, body), offers: [] });
  }

  @Post('admin/subscription-plans/:planId/versions')
  @ApiSession()
  @HttpCode(HttpStatus.CREATED)
  @RequireStepUp()
  @IdempotentRoute()
  @ApiOperation({
    summary: 'Publish a version of a plan',
    description:
      'ADS-020, ADS-025, ADS-026: a monthly price in the billing currency, the named entitlements, a ' +
      'trial length and the terms shown before purchase. There is no field for a number of listings. ' +
      'Never changed: a new price or set of entitlements is a new version, and a subscriber keeps the ' +
      'version it pays for. With `endsAt` it is a promotion: a subscriber’s first month to start at or ' +
      'after it is billed at the plan’s newest standard version, with nobody acting. Audited.',
  })
  @ApiCreatedResponse({ type: SubscriptionPlanVersionViewDto })
  @ApiErrors(
    ADMIN_IN_PERSON,
    [404, 'NOT_FOUND: no such plan'],
    [
      422,
      'VALIDATION_FAILED, including a promotion of a plan with no standard version to end into',
    ],
  )
  async publish(
    @CurrentUser() subject: UserSubject,
    @Param('planId', uuidParam('planId')) planId: string,
    @Body() body: PublishSubscriptionPlanVersionRequestDto,
  ): Promise<SubscriptionPlanVersionView> {
    return presentPlanVersion(await this.publishVersion.execute(subject, planId, body));
  }
}

/**
 * An organization's subscription (ADS-020 to ADS-026). Its administrators
 * subscribe, change and cancel, in person; its members, and platform
 * administrators, finance and support, read it.
 */
@ApiTags('Subscriptions')
@ApiSession()
@Controller()
export class OrganizationSubscriptionController {
  constructor(
    private readonly subscribe: SubscribeUseCase,
    private readonly changeSubscription: ChangeSubscriptionUseCase,
    private readonly getSubscription: GetSubscriptionUseCase,
    private readonly getEntitlements: GetEntitlementsUseCase,
    private readonly listInvoices: ListSubscriptionInvoicesUseCase,
    private readonly getInvoice: GetSubscriptionInvoiceUseCase,
    private readonly payInSandbox: PaySubscriptionInSandboxUseCase,
  ) {}

  @Get('organizations/:organizationId/subscription')
  @ApiOperation({
    summary: 'The organization’s subscription',
    description:
      'Its open subscription, or its latest. `standing` and `entitlements` are read from the clock at ' +
      'this request (ADS-021); `state` is the record, brought up to date by the billing job within a ' +
      'minute. `dunning` shows an unpaid month: the steps written and the day the entitlements end ' +
      'unless it is paid (ADS-024).',
  })
  @ApiOkResponse({ type: SubscriptionViewDto })
  @ApiErrors([404, 'NOT_FOUND: no subscription, or not yours to see'])
  async get(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
  ): Promise<SubscriptionView> {
    return presentSubscription(await this.getSubscription.execute(subject, organizationId));
  }

  @Post('organizations/:organizationId/subscription')
  @HttpCode(HttpStatus.CREATED)
  @IdempotentRoute()
  @ApiOperation({
    summary: 'Subscribe to a plan',
    description:
      'ADS-020, ADS-023, ADS-025, ADS-026: to a version on offer now, accepting its terms. With a trial the ' +
      'organization has not had on this plan, it is live at once, and its first invoice comes seven days ' +
      'before the trial ends. Otherwise it is `pending`, its first month invoiced from today, and grants ' +
      'nothing until that is paid; unpaid for fourteen days, it ends. A repeat with the same key returns ' +
      'the same subscription. Nothing about the organization’s listings changes. An administrator, in ' +
      'person.',
  })
  @ApiCreatedResponse({ type: SubscriptionViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN to anyone but an administrator of the organization, in person'],
    ORGANIZATION_CONCEALED,
    [
      409,
      'SUBSCRIPTION_BILLING_OFF while fee collection is switched off; SUBSCRIPTION_EXISTS while it has a subscription pending or live; SUBSCRIPTION_PLAN_NOT_OFFERED for a version not on offer now; ORGANIZATION_STATE_INVALID unless the organization is active',
    ],
    INVALID,
  )
  async create(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Body() body: SubscribeRequestDto,
    @Headers(Header.IdempotencyKey) key: string,
  ): Promise<SubscriptionView> {
    const result = await this.subscribe.execute(subject, organizationId, body, key);
    return presentSubscription(result.record);
  }

  @Patch('organizations/:organizationId/subscription')
  @IdempotentRoute()
  @ApiOperation({
    summary: 'Cancel, undo a cancellation, or change the plan',
    description:
      'ADS-021, ADS-022, ADS-025: one change at a time. Cancelling ends the subscription when its cover ' +
      'ends, with no refund of part of a month and no dunning; a pending one ends now. An upgrade, to a ' +
      'version dearer per month, is in force at once and priced from the next invoice (the product ' +
      "owner's rule of 2026-12-15, as revised that day): every month covering a date from today on, one " +
      'paid in advance and a trial included, runs out on the new version, with no fresh month, no ' +
      "proration and no refund, and the cover's end does not move. An unpaid invoice is replaced by one " +
      'at the new price. In the dunning sequence of an unpaid month, an upgrade reprices that month and ' +
      'its clock runs on. Any other plan ' +
      'change takes effect from the next month, with no proration: an unpaid invoice for that month is ' +
      'replaced by one for the new version. A downgrade deletes nothing: a capability the new version ' +
      'lacks is switched off when its month begins, every refusal it causes names the capability and ' +
      'the route to restore it, and an upgrade switches it back on. No listing is paused, hidden or ' +
      'withdrawn by any change. An administrator, in person.',
  })
  @ApiOkResponse({ type: SubscriptionViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN to anyone but an administrator of the organization, in person'],
    [404, 'NOT_FOUND: no subscription pending or live, or not yours to see'],
    [
      409,
      'SUBSCRIPTION_BILLING_OFF for a plan change while fee collection is switched off; SUBSCRIPTION_PLAN_NOT_OFFERED for a version not on offer now; SUBSCRIPTION_STATE_INVALID when the change does not apply to the subscription as it stands, an upgrade included while a chargeback has left it uncovered until a month already paid for begins',
    ],
    INVALID,
  )
  async change(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Body() body: ChangeSubscriptionRequestDto,
  ): Promise<SubscriptionView> {
    return presentSubscription(
      await this.changeSubscription.execute(subject, organizationId, body),
    );
  }

  @Get('organizations/:organizationId/entitlements')
  @ApiOperation({
    summary: 'What the organization holds now',
    description:
      'ADS-020, ADS-021: the named entitlements in force at this request, from its subscription or, with ' +
      'none in force, the baseline. Read from the database on every request and never cached, so a ' +
      'lapse, the end of a cancelled subscription or a downgrade shows here at once.',
  })
  @ApiOkResponse({ type: OrganizationEntitlementsViewDto })
  @ApiErrors(ORGANIZATION_CONCEALED)
  async entitlements(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
  ): Promise<OrganizationEntitlementsView> {
    return presentEntitlements(await this.getEntitlements.execute(subject, organizationId));
  }

  @Get('organizations/:organizationId/subscription-invoices')
  @ApiOperation({ summary: 'The organization’s subscription invoices, newest first' })
  @ApiOkResponse({ type: SubscriptionInvoicePageDto })
  @ApiErrors(ORGANIZATION_CONCEALED, INVALID)
  async invoices(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<SubscriptionInvoiceView>> {
    const page = await this.listInvoices.execute(subject, organizationId, query);
    return { items: page.items.map(presentSubscriptionInvoice), pageInfo: page.pageInfo };
  }

  @Get('subscription-invoices/:invoiceId')
  @ApiOperation({ summary: 'One subscription invoice, every figure as issued' })
  @ApiOkResponse({ type: SubscriptionInvoiceViewDto })
  @ApiErrors(INVOICE_CONCEALED)
  async invoice(
    @CurrentUser() subject: UserSubject,
    @Param('invoiceId', uuidParam('invoiceId')) invoiceId: string,
  ): Promise<SubscriptionInvoiceView> {
    return presentSubscriptionInvoice(await this.getInvoice.execute(subject, invoiceId));
  }

  @Post('subscription-invoices/:invoiceId/sandbox-payments')
  @HttpCode(HttpStatus.CREATED)
  @IdempotentRoute()
  @ApiOperation({
    summary: 'Pay a subscription invoice in the sandbox',
    description:
      'What the sandbox’s hosted checkout reports. It signs a provider event and delivers it to the ' +
      'webhook inbox; only that verified event, for the invoice’s exact total, pays the invoice, grants ' +
      'its month and posts it to the ledger, once. Sandbox only. Returns the invoice.',
  })
  @ApiCreatedResponse({ type: SubscriptionInvoiceViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN to anyone but an administrator or finance member, in person'],
    BILLING_OFF,
    INVOICE_CONCEALED,
    INVALID,
  )
  async pay(
    @CurrentUser() subject: UserSubject,
    @Param('invoiceId', uuidParam('invoiceId')) invoiceId: string,
    @Body() body: SandboxSubscriptionPaymentRequestDto,
  ): Promise<SubscriptionInvoiceView> {
    return presentSubscriptionInvoice(
      await this.payInSandbox.execute(subject, invoiceId, body.outcome),
    );
  }
}
