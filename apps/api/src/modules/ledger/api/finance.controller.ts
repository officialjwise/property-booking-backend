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
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Header } from '@officialjwise/property-booking-contracts';
import type {
  CurrencyConversionView,
  CursorPage,
  FinanceAlertView,
  LedgerPostingView,
  TrialBalanceView,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { IdempotentRoute } from '@/common/idempotency/idempotent.decorator';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, RequireStepUp, type UserSubject } from '@/modules/authorization/public';
import {
  AcknowledgeFinanceAlertUseCase,
  ConvertCurrencyUseCase,
  GetLedgerPostingUseCase,
  GetTrialBalanceUseCase,
  ListFinanceAlertsUseCase,
  ListLedgerPostingsUseCase,
  ReverseLedgerPostingUseCase,
} from '../application/finance.use-cases';
import {
  CurrencyConversionRequestDto,
  CurrencyConversionViewDto,
  FinanceAlertListQueryDto,
  FinanceAlertPageDto,
  FinanceAlertViewDto,
  LedgerPostingListQueryDto,
  LedgerPostingPageDto,
  LedgerPostingViewDto,
  LedgerReversalRequestDto,
  TrialBalanceQueryDto,
  TrialBalanceViewDto,
} from './finance.dto';
import { presentAlert, presentConversion, presentPosting, presentTrialBalance } from './presenters';

const FORBIDDEN = [403, 'FORBIDDEN: finance staff only'] as const;
const INVALID = [422, 'VALIDATION_FAILED'] as const;
const STEP_UP = [
  403,
  'FORBIDDEN for anyone but finance staff; STEP_UP_REQUIRED when the last re-authentication is more than five minutes old',
] as const;

/**
 * The platform's books, for finance staff (ADR-0004, PAY-024 to PAY-031).
 * Read-only but for two entries a person may make, each under a fresh
 * re-authentication and an `Idempotency-Key`: a reversal and a conversion.
 * Nothing here moves money at a provider; it records what moved.
 */
@ApiTags('Finance')
@ApiSession()
@Controller('admin')
export class FinanceController {
  constructor(
    private readonly trialBalance: GetTrialBalanceUseCase,
    private readonly listPostings: ListLedgerPostingsUseCase,
    private readonly getPosting: GetLedgerPostingUseCase,
    private readonly reversePosting: ReverseLedgerPostingUseCase,
    private readonly convertCurrency: ConvertCurrencyUseCase,
    private readonly listAlerts: ListFinanceAlertsUseCase,
    private readonly acknowledgeAlert: AcknowledgeFinanceAlertUseCase,
  ) {}

  @Get('trial-balance')
  @ApiOperation({
    summary: 'The trial balance for any instant',
    description:
      'Every posting effective at or before `asOf`, summed by currency and account type. Debits equal ' +
      'credits in every currency, or the trial balance job has already raised an alert (PAY-031).',
  })
  @ApiOkResponse({ type: TrialBalanceViewDto })
  @ApiErrors(FORBIDDEN, INVALID)
  async getTrialBalance(
    @CurrentUser() subject: UserSubject,
    @Query() query: TrialBalanceQueryDto,
  ): Promise<TrialBalanceView> {
    const asOf = query.asOf === undefined ? undefined : new Date(query.asOf);
    return presentTrialBalance(await this.trialBalance.execute(subject, asOf));
  }

  @Get('ledger-postings')
  @ApiOperation({
    summary: 'Ledger postings, newest recorded first',
    description: 'Filter by booking, kind or the provider’s reference.',
  })
  @ApiOkResponse({ type: LedgerPostingPageDto })
  @ApiErrors(FORBIDDEN, INVALID)
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: LedgerPostingListQueryDto,
  ): Promise<CursorPage<LedgerPostingView>> {
    const page = await this.listPostings.execute(
      subject,
      { bookingId: query.bookingId, kind: query.kind, externalReference: query.externalReference },
      query,
    );
    return { items: page.items.map(presentPosting), pageInfo: page.pageInfo };
  }

  @Get('ledger-postings/:postingId')
  @ApiOperation({ summary: 'One posting, with its lines and what reversed it' })
  @ApiOkResponse({ type: LedgerPostingViewDto })
  @ApiErrors(FORBIDDEN, [404, 'NOT_FOUND'])
  async get(
    @CurrentUser() subject: UserSubject,
    @Param('postingId', uuidParam('postingId')) postingId: string,
  ): Promise<LedgerPostingView> {
    return presentPosting(await this.getPosting.execute(subject, postingId));
  }

  @Post('ledger-postings/:postingId/reversals')
  @HttpCode(HttpStatus.CREATED)
  @RequireStepUp()
  @IdempotentRoute()
  @ApiOperation({
    summary: 'Reverse a posting',
    description:
      'PAY-026: a new posting moving every amount of the original back, effective now, naming it and ' +
      'saying why. The original is never changed. A posting is reversed once; to undo a reversal, ' +
      'reverse the reversal. Audited.',
  })
  @ApiCreatedResponse({ type: LedgerPostingViewDto })
  @ApiErrors(STEP_UP, [404, 'NOT_FOUND'], [409, 'POSTING_ALREADY_REVERSED'], INVALID)
  async reverse(
    @CurrentUser() subject: UserSubject,
    @Param('postingId', uuidParam('postingId')) postingId: string,
    @Body() body: LedgerReversalRequestDto,
  ): Promise<LedgerPostingView> {
    return presentPosting(await this.reversePosting.execute(subject, postingId, body.reason));
  }

  @Post('currency-conversions')
  @HttpCode(HttpStatus.CREATED)
  @RequireStepUp()
  @IdempotentRoute()
  @ApiOperation({
    summary: 'Record a conversion between currencies',
    description:
      'PAY-029: two postings, one in each currency, through the conversion account, and the rate ' +
      'exactly as stated with when and where it was quoted. Moves no more than the account holds. Audited.',
  })
  @ApiCreatedResponse({ type: CurrencyConversionViewDto })
  @ApiErrors(STEP_UP, INVALID)
  async convert(
    @CurrentUser() subject: UserSubject,
    @Body() body: CurrencyConversionRequestDto,
    @Headers(Header.IdempotencyKey) key: string,
  ): Promise<CurrencyConversionView> {
    return presentConversion(
      await this.convertCurrency.execute(
        subject,
        {
          accountType: body.accountType,
          organizationId: body.organizationId,
          fromAmountMinor: body.from.amountMinor,
          fromCurrency: body.from.currency,
          toCurrency: body.toCurrency,
          rate: body.rate,
          rateQuotedAt: new Date(body.rateQuotedAt),
          rateSource: body.rateSource,
          reason: body.reason,
        },
        key,
      ),
    );
  }

  @Get('finance-alerts')
  @ApiOperation({
    summary: 'What finance must look at, newest first',
    description: 'Open alerts only, unless `includeAcknowledged` is true.',
  })
  @ApiOkResponse({ type: FinanceAlertPageDto })
  @ApiErrors(FORBIDDEN, INVALID)
  async alerts(
    @CurrentUser() subject: UserSubject,
    @Query() query: FinanceAlertListQueryDto,
  ): Promise<CursorPage<FinanceAlertView>> {
    const page = await this.listAlerts.execute(subject, query.includeAcknowledged ?? false, query);
    return { items: page.items.map(presentAlert), pageInfo: page.pageInfo };
  }

  @Post('finance-alerts/:alertId/acknowledgements')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Acknowledge an alert',
    description: 'Once, by the person who will act on it. The alert stays; it is never deleted.',
  })
  @ApiCreatedResponse({ type: FinanceAlertViewDto })
  @ApiErrors(FORBIDDEN, [404, 'NOT_FOUND'], [409, 'CONFLICT when already acknowledged'])
  async acknowledge(
    @CurrentUser() subject: UserSubject,
    @Param('alertId', uuidParam('alertId')) alertId: string,
  ): Promise<FinanceAlertView> {
    return presentAlert(await this.acknowledgeAlert.execute(subject, alertId));
  }
}
