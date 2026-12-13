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
  type ListingFeeInvoiceView,
  type ListingFeeReceiptView,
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
import { PayListingFeeInSandboxUseCase } from '../application/fee-payment.use-cases';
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
import { presentFee, presentInvoice, presentReceipt } from './presenters';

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
      'per listing intent and currency, newest first. With `history=true`, superseded fees too. A fee ' +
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
      'FEE-001, FEE-002, FEE-014, FEE-016: the monthly fee for one listing intent in one currency, from ' +
      '`effectiveFrom` (now if omitted, never in the past). The fee it replaces is kept, and so is every ' +
      'invoice issued under it: a change, up or down, applies from the next invoice only. The tax ' +
      'treatment is stated; `none` is the only one. Audited.',
  })
  @ApiCreatedResponse({ type: ListingFeeViewDto })
  @ApiErrors(
    [
      403,
      'FORBIDDEN for anyone but a platform administrator in person; STEP_UP_REQUIRED when the last re-authentication is more than five minutes old',
    ],
    [
      409,
      'LISTING_FEE_CHANGE_TOO_EARLY when an invoice was issued at or after effectiveFrom; CONFLICT when a fee already takes effect at that instant',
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
  ) {}

  @Post('listings/:listingId/fee-invoices')
  @HttpCode(HttpStatus.CREATED)
  @IdempotentRoute()
  @ApiOperation({
    summary: 'Invoice a listing’s next period',
    description:
      'FEE-004, FEE-005, FEE-014: one month, in advance, in the property’s calendar, following on from ' +
      'the last paid period while it runs. The fee comes from the schedule in force now, in the currency ' +
      'the listing is priced in, and is stored on the invoice with its tax (zero) and total; the body is ' +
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
      'LISTING_FEE_INVOICE_OPEN when an unpaid invoice for the next period exists; LISTING_FEE_NOT_SCHEDULED when no fee is in force for the intent and currency; LISTING_FEE_INVOICE_STATE_INVALID when the listing cannot be invoiced now',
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
      'FEE-009, INV-B10: rebuilt on every read from the invoice’s stored figures and the ledger posting ' +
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
}
