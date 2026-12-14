import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  type PipeTransform,
} from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ErrorCode,
  Header,
  type CursorPage,
  type FeeReconciliationItemView,
  type FeeReconciliationRunView,
  type ListingFeeDisputeDetailView,
  type ListingFeeDisputeView,
  type ListingFeeInvoiceView,
  type ListingFeeReceiptView,
  type ListingFeeStandingView,
  type ListingFeeView,
} from '@officialjwise/property-booking-contracts';
import { AppError } from '@/common/errors/app-error';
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
import {
  GetListingFeeInvoiceUseCase,
  GetListingFeeReceiptUseCase,
  IssueListingFeeInvoiceUseCase,
  ListListingFeeInvoicesUseCase,
} from '../application/fee-invoice.use-cases';
import {
  GetListingFeeDisputeUseCase,
  ListListingFeeDisputesUseCase,
  ReportListingFeeDisputeInSandboxUseCase,
  SubmitListingFeeDisputeEvidenceUseCase,
} from '../application/fee-disputes.use-cases';
import { PayListingFeeInSandboxUseCase } from '../application/fee-payment.use-cases';
import {
  ListFeeReconciliationItemsUseCase,
  ResolveFeeReconciliationItemUseCase,
  RunFeeReconciliationUseCase,
} from '../application/fee-reconciliation.use-cases';
import { GetListingFeeStandingUseCase } from '../application/fee-standing.use-cases';
import {
  ListListingFeesUseCase,
  ScheduleListingFeeUseCase,
} from '../application/fee-schedule.use-cases';
import {
  IssueListingFeeInvoiceRequestDto,
  ListingFeeInvoicePageDto,
  ListingFeeInvoiceViewDto,
  ListingFeeListQueryDto,
  ListingFeePageDto,
  ListingFeeReceiptViewDto,
  ListingFeeViewDto,
  SandboxListingFeePaymentRequestDto,
  ScheduleListingFeeRequestDto,
} from './fees.dto';
import {
  FeeReconciliationItemListQueryDto,
  FeeReconciliationItemPageDto,
  FeeReconciliationItemViewDto,
  FeeReconciliationRunViewDto,
  ListingFeeDisputeDetailViewDto,
  ListingFeeDisputeListQueryDto,
  ListingFeeDisputePageDto,
  ListingFeeStandingViewDto,
  ResolveFeeReconciliationItemRequestDto,
  SandboxListingFeeDisputeRequestDto,
  StartFeeReconciliationRunRequestDto,
  SubmitListingFeeDisputeEvidenceRequestDto,
} from './fee-operations.dto';
import {
  presentDispute,
  presentDisputeDetail,
  presentFee,
  presentInvoice,
  presentItem,
  presentReceipt,
  presentRun,
  presentStanding,
} from './presenters';

const INVALID = [422, 'VALIDATION_FAILED'] as const;
const LISTING_CONCEALED = [404, 'NOT_FOUND: no such listing, or not yours to see'] as const;
const INVOICE_CONCEALED = [404, 'NOT_FOUND: no such invoice, or not yours to see'] as const;
/**
 * An invoice's figures are the server's to find (INV-B11), so its request
 * carries no field at all, and a field sent is refused rather than ignored.
 * The global pipe cannot say so: it refuses a class with no rules in it.
 */
const NOTHING: PipeTransform<unknown, Record<string, never>> = {
  transform(value: unknown) {
    const fields = value && typeof value === 'object' ? Object.keys(value) : [];
    if (
      fields.length > 0 ||
      (value !== undefined && (typeof value !== 'object' || value === null))
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, 'The request failed validation.', {
        details: fields.map((field) => ({
          field,
          rule: 'whitelistValidation',
          message: `property ${field} should not exist`,
        })),
      });
    }
    return {};
  },
};

const DISABLED = [403, 'FEATURE_DISABLED while fee collection is switched off'] as const;

/**
 * The fee schedule (FEE-001 to FEE-003). Anyone reads it; a platform
 * administrator, in person and freshly re-authenticated, adds to it.
 */
@ApiTags('Listing fees')
@Controller()
export class ListingFeesController {
  constructor(
    private readonly scheduleFee: ScheduleListingFeeUseCase,
    private readonly listFees: ListListingFeesUseCase,
  ) {}

  @Get('listing-fees')
  @Public()
  @ApiOperation({
    summary: 'The listing fees in force, and those scheduled',
    description:
      'FEE-003: public, so an organization knows what a listing costs before it lists. One monthly fee ' +
      'per listing intent, in the platform’s billing currency, newest first. With `history=true`, superseded fees too. A fee ' +
      'applies to invoices issued while it is in force; an invoice keeps the fee it was issued with.',
  })
  @ApiOkResponse({ type: ListingFeePageDto })
  @ApiErrors(INVALID)
  async list(@Query() query: ListingFeeListQueryDto): Promise<CursorPage<ListingFeeView>> {
    const page = await this.listFees.execute(query);
    return { items: page.items.map(presentFee), pageInfo: page.pageInfo };
  }

  @Post('admin/listing-fees')
  @ApiSession()
  @HttpCode(HttpStatus.CREATED)
  @RequireStepUp()
  @IdempotentRoute()
  @ApiOperation({
    summary: 'Schedule a listing fee',
    description:
      'FEE-001, FEE-002, FEE-014, FEE-016, FEE-017, FEE-018: the monthly fee for one listing intent, in ' +
      'the platform’s billing currency and no other, from ' +
      '`effectiveFrom` (now if omitted, never in the past). The fee it replaces is kept, and so is every ' +
      'invoice issued under it: a change, up or down, applies from the next invoice only. The tax ' +
      'treatment is stated; `none` is the only one. Refused while fee collection is switched off, ' +
      'because a scheduled fee cannot be withdrawn and nobody could pay it. Audited.',
  })
  @ApiCreatedResponse({ type: ListingFeeViewDto })
  @ApiErrors(
    [
      403,
      'FORBIDDEN for anyone but a platform administrator in person; STEP_UP_REQUIRED when the last re-authentication is more than five minutes old',
    ],
    [
      409,
      'LISTING_FEE_COLLECTION_OFF while fee collection is switched off; LISTING_FEE_CHANGE_TOO_EARLY when an invoice was issued at or after effectiveFrom; CONFLICT when a fee already takes effect at that instant',
    ],
    INVALID,
  )
  async schedule(
    @CurrentUser() subject: UserSubject,
    @Body() body: ScheduleListingFeeRequestDto,
  ): Promise<ListingFeeView> {
    return presentFee(await this.scheduleFee.execute(subject, body));
  }
}

/**
 * A listing's fee invoices (FEE-004 to FEE-009, FEE-014). The organization
 * that lists invoices a listing's next period and pays it through the
 * provider; only the provider's verified event marks it paid.
 */
@ApiTags('Listing fees')
@ApiSession()
@Controller()
export class ListingFeeInvoicesController {
  constructor(
    private readonly issueInvoice: IssueListingFeeInvoiceUseCase,
    private readonly getInvoice: GetListingFeeInvoiceUseCase,
    private readonly listInvoices: ListListingFeeInvoicesUseCase,
    private readonly getReceipt: GetListingFeeReceiptUseCase,
    private readonly payInSandbox: PayListingFeeInSandboxUseCase,
    private readonly getStanding: GetListingFeeStandingUseCase,
    private readonly disputeInSandbox: ReportListingFeeDisputeInSandboxUseCase,
  ) {}

  @Get('listings/:listingId/fee-standing')
  @ApiOperation({
    summary: 'Where a listing stands for its listing fee',
    description:
      'FEE-020: for the billing screen. Whether anything is owed, the fee in force for its intent, ' +
      'the paid period covering today, the first date nothing covers, how long a response window ' +
      'has left, and the unpaid invoice if there is one; all as of `asOf`. The standing is the one ' +
      'the publish gate and every public read use. Any member of the listing organization, and ' +
      'invoice staff.',
  })
  @ApiOkResponse({ type: ListingFeeStandingViewDto })
  @ApiErrors(LISTING_CONCEALED)
  async standing(
    @CurrentUser() subject: UserSubject,
    @Param('listingId', uuidParam('listingId')) listingId: string,
  ): Promise<ListingFeeStandingView> {
    return presentStanding(await this.getStanding.execute(subject, listingId));
  }

  @Post('listings/:listingId/fee-invoices')
  @HttpCode(HttpStatus.CREATED)
  @IdempotentRoute()
  @ApiOperation({
    summary: 'Invoice a listing’s next period',
    description:
      'FEE-004, FEE-005, FEE-014, FEE-021: in advance, in the property’s calendar, for the earliest ' +
      'dates from today that no paid period covers: one month, or up to a period already paid if that ' +
      'comes sooner, as when a chargeback leaves dates uncovered before one. A shorter period costs ' +
      'the full monthly fee; nothing is pro-rated. The fee comes from the schedule in force now for the ' +
      'listing’s intent, in the platform’s billing currency whatever the listing is priced in ' +
      '(FEE-018), and is stored on the invoice with its tax (zero) and total; the body is ' +
      'empty and any field in it is refused. A repeat with the same key returns the same invoice. An ' +
      'administrator, agent or finance member of the listing organization.',
  })
  @ApiBody({ type: IssueListingFeeInvoiceRequestDto, required: false })
  @ApiCreatedResponse({ type: ListingFeeInvoiceViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN to other members; FEATURE_DISABLED while fee collection is switched off'],
    LISTING_CONCEALED,
    [
      409,
      'LISTING_FEE_INVOICE_OPEN when an unpaid invoice for those dates exists (an unpaid invoice for any other dates is voided and replaced); LISTING_FEE_NOT_SCHEDULED when no fee is in force for the intent; LISTING_FEE_INVOICE_STATE_INVALID when the listing cannot be invoiced now, or is paid for more than a month ahead',
    ],
    INVALID,
  )
  async issue(
    @CurrentUser() subject: UserSubject,
    @Param('listingId', uuidParam('listingId')) listingId: string,
    @Body(NOTHING) _body: Record<string, never>,
    @Headers(Header.IdempotencyKey) key: string,
  ): Promise<ListingFeeInvoiceView> {
    return presentInvoice((await this.issueInvoice.execute(subject, listingId, key)).invoice);
  }

  @Get('listings/:listingId/fee-invoices')
  @ApiOperation({ summary: 'A listing’s fee invoices, newest first' })
  @ApiOkResponse({ type: ListingFeeInvoicePageDto })
  @ApiErrors(LISTING_CONCEALED, INVALID)
  async list(
    @CurrentUser() subject: UserSubject,
    @Param('listingId', uuidParam('listingId')) listingId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<ListingFeeInvoiceView>> {
    const page = await this.listInvoices.execute(subject, listingId, query);
    return { items: page.items.map(presentInvoice), pageInfo: page.pageInfo };
  }

  @Get('listing-fee-invoices/:invoiceId')
  @ApiOperation({ summary: 'One fee invoice, every figure as issued' })
  @ApiOkResponse({ type: ListingFeeInvoiceViewDto })
  @ApiErrors(INVOICE_CONCEALED)
  async get(
    @CurrentUser() subject: UserSubject,
    @Param('invoiceId', uuidParam('invoiceId')) invoiceId: string,
  ): Promise<ListingFeeInvoiceView> {
    return presentInvoice(await this.getInvoice.execute(subject, invoiceId));
  }

  @Get('listing-fee-invoices/:invoiceId/receipt')
  @ApiOperation({
    summary: 'The receipt for a paid invoice',
    description:
      'FEE-009, INV-B13: rebuilt on every read from the invoice’s stored figures and the ledger posting ' +
      'its payment made. The fee line; a tax line only when a tax was charged, and none is.',
  })
  @ApiOkResponse({ type: ListingFeeReceiptViewDto })
  @ApiErrors(INVOICE_CONCEALED, [409, 'LISTING_FEE_INVOICE_STATE_INVALID until it is paid'])
  async receipt(
    @CurrentUser() subject: UserSubject,
    @Param('invoiceId', uuidParam('invoiceId')) invoiceId: string,
  ): Promise<ListingFeeReceiptView> {
    return presentReceipt(await this.getReceipt.execute(subject, invoiceId));
  }

  @Post('listing-fee-invoices/:invoiceId/sandbox-payments')
  @HttpCode(HttpStatus.CREATED)
  @IdempotentRoute()
  @ApiOperation({
    summary: 'Pay an invoice in the sandbox',
    description:
      'What the sandbox’s hosted checkout reports. It signs a provider event and delivers it to the ' +
      'webhook inbox; only that verified event, for the invoice’s exact total, pays the invoice and ' +
      'grants its period, once. Sandbox only. Returns the invoice.',
  })
  @ApiCreatedResponse({ type: ListingFeeInvoiceViewDto })
  @ApiErrors([403, 'FORBIDDEN to other members'], DISABLED, INVOICE_CONCEALED, INVALID)
  async pay(
    @CurrentUser() subject: UserSubject,
    @Param('invoiceId', uuidParam('invoiceId')) invoiceId: string,
    @Body() body: SandboxListingFeePaymentRequestDto,
  ): Promise<ListingFeeInvoiceView> {
    return presentInvoice(await this.payInSandbox.execute(subject, invoiceId, body.outcome));
  }

  @Post('listing-fee-invoices/:invoiceId/sandbox-disputes')
  @HttpCode(HttpStatus.CREATED)
  @IdempotentRoute()
  @ApiOperation({
    summary: 'Dispute an invoice’s payment in the sandbox',
    description:
      'What the sandbox provider would report about the payer’s bank disputing the payment: opened, ' +
      'won or lost. It signs a provider event and delivers it to the webhook inbox; only that event ' +
      'changes anything. A lost dispute is the chargeback: the payment is reversed, its period ends ' +
      'today, and the listing lapses (FEE-019). Finance staff, in person. Sandbox only.',
  })
  @ApiCreatedResponse({ type: ListingFeeDisputeDetailViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN to anyone but finance staff in person'],
    DISABLED,
    INVOICE_CONCEALED,
    [409, 'LISTING_FEE_DISPUTE_STATE_INVALID when the payment paid nothing that could move'],
    INVALID,
  )
  async dispute(
    @CurrentUser() subject: UserSubject,
    @Param('invoiceId', uuidParam('invoiceId')) invoiceId: string,
    @Body() body: SandboxListingFeeDisputeRequestDto,
  ): Promise<ListingFeeDisputeDetailView> {
    return presentDisputeDetail(
      await this.disputeInSandbox.execute(subject, invoiceId, body.outcome),
    );
  }
}

const FINANCE_ONLY = [403, 'FORBIDDEN to anyone but finance staff'] as const;
const FINANCE_IN_PERSON = [
  403,
  'FORBIDDEN to anyone but finance staff, acting as themselves',
] as const;

/**
 * Disputes of fee payments and reconciliation with the provider
 * (PAY-050 to PAY-054). Finance staff read them, and act on them in person.
 */
@ApiTags('Listing fee finance')
@ApiSession()
@Controller()
export class ListingFeeFinanceController {
  constructor(
    private readonly listDisputes: ListListingFeeDisputesUseCase,
    private readonly getDispute: GetListingFeeDisputeUseCase,
    private readonly submitEvidence: SubmitListingFeeDisputeEvidenceUseCase,
    private readonly reconcile: RunFeeReconciliationUseCase,
    private readonly listItems: ListFeeReconciliationItemsUseCase,
    private readonly resolveItem: ResolveFeeReconciliationItemUseCase,
  ) {}

  @Get('admin/listing-fee-disputes')
  @ApiOperation({ summary: 'Disputes of fee payments, newest first (PAY-053)' })
  @ApiOkResponse({ type: ListingFeeDisputePageDto })
  @ApiErrors(FINANCE_ONLY, INVALID)
  async disputes(
    @CurrentUser() subject: UserSubject,
    @Query() query: ListingFeeDisputeListQueryDto,
  ): Promise<CursorPage<ListingFeeDisputeView>> {
    const page = await this.listDisputes.execute(subject, query);
    return { items: page.items.map(presentDispute), pageInfo: page.pageInfo };
  }

  @Get('admin/listing-fee-disputes/:disputeId')
  @ApiOperation({ summary: 'One dispute, with the evidence submitted for it' })
  @ApiOkResponse({ type: ListingFeeDisputeDetailViewDto })
  @ApiErrors(FINANCE_ONLY, [404, 'NOT_FOUND'])
  async disputeById(
    @CurrentUser() subject: UserSubject,
    @Param('disputeId', uuidParam('disputeId')) disputeId: string,
  ): Promise<ListingFeeDisputeDetailView> {
    return presentDisputeDetail(await this.getDispute.execute(subject, disputeId));
  }

  @Post('admin/listing-fee-disputes/:disputeId/evidence')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Submit a dispute’s evidence to the provider',
    description:
      'PAY-054: assembled by the server from what it stored, and nothing else: the invoice as issued, ' +
      'the schedule entry its fee came from, the provider’s events, the ledger postings and the ' +
      'period. Its SHA-256 is recorded with it and is what the provider is handed. Once, while the ' +
      'dispute is open; fixed after. The body says why. Audited.',
  })
  @ApiCreatedResponse({ type: ListingFeeDisputeDetailViewDto })
  @ApiErrors(
    FINANCE_IN_PERSON,
    [404, 'NOT_FOUND'],
    [409, 'LISTING_FEE_DISPUTE_STATE_INVALID unless the dispute is open'],
    INVALID,
  )
  async evidence(
    @CurrentUser() subject: UserSubject,
    @Param('disputeId', uuidParam('disputeId')) disputeId: string,
    @Body() body: SubmitListingFeeDisputeEvidenceRequestDto,
  ): Promise<ListingFeeDisputeDetailView> {
    return presentDisputeDetail(await this.submitEvidence.execute(subject, disputeId, body.note));
  }

  @Post('admin/fee-reconciliation-runs')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Reconcile fee payments with the provider’s settlement report',
    description:
      'PAY-050, PAY-051: compares the captures and chargebacks the platform recorded on a UTC date with ' +
      'the provider’s report for it. Each line is matched, mismatched, missing or unexpected. Running ' +
      'it again with the same report gives the same result and writes nothing: the earlier run is ' +
      'returned with `replayed` true. Nothing here moves money. Audited.',
  })
  @ApiCreatedResponse({ type: FeeReconciliationRunViewDto })
  @ApiErrors(FINANCE_IN_PERSON, INVALID)
  async run(
    @CurrentUser() subject: UserSubject,
    @Body() body: StartFeeReconciliationRunRequestDto,
  ): Promise<FeeReconciliationRunView> {
    return presentRun(await this.reconcile.execute(subject, body.settlementDate));
  }

  @Get('admin/fee-reconciliation-items')
  @ApiOperation({
    summary: 'The reconciliation queue, oldest first (PAY-052)',
    description:
      'Open items by default: neither matched nor resolved, each with how many days it has waited. ' +
      '`open=false` lists every item.',
  })
  @ApiOkResponse({ type: FeeReconciliationItemPageDto })
  @ApiErrors(FINANCE_ONLY, INVALID)
  async items(
    @CurrentUser() subject: UserSubject,
    @Query() query: FeeReconciliationItemListQueryDto,
  ): Promise<CursorPage<FeeReconciliationItemView>> {
    const page = await this.listItems.execute(subject, query);
    return { items: page.items.map(presentItem), pageInfo: page.pageInfo };
  }

  @Post('admin/fee-reconciliation-items/:itemId/resolutions')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Record what finance found about an item',
    description:
      'PAY-052: once per item, beside it; the item itself is never edited. Not for a matched item. Audited.',
  })
  @ApiCreatedResponse({ type: FeeReconciliationItemViewDto })
  @ApiErrors(
    FINANCE_IN_PERSON,
    [404, 'NOT_FOUND'],
    [409, 'RECONCILIATION_ITEM_NOT_OPEN when it is matched or already resolved'],
    INVALID,
  )
  async resolve(
    @CurrentUser() subject: UserSubject,
    @Param('itemId', uuidParam('itemId')) itemId: string,
    @Body() body: ResolveFeeReconciliationItemRequestDto,
  ): Promise<FeeReconciliationItemView> {
    return presentItem(await this.resolveItem.execute(subject, itemId, body.note));
  }
}
