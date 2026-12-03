import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type {
  BookingEventView,
  BookingReceiptView,
  BookingView,
  CancellationTermsView,
  CursorPage,
  HoldView,
  QuoteView,
  ReconciliationItemView,
} from '@officialjwise/property-booking-contracts';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { IdempotentRoute } from '@/common/idempotency/idempotent.decorator';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, type UserSubject } from '@/modules/authorization/public';
import {
  AmendBookingUseCase,
  CancelBookingUseCase,
  GetCancellationTermsUseCase,
  RecordStayProgressUseCase,
} from '../application/booking-changes.use-cases';
import {
  CreateBookingUseCase,
  GetBookingUseCase,
  GetReceiptUseCase,
  ListBookingEventsUseCase,
  ListMyBookingsUseCase,
  ListOrganizationBookingsUseCase,
} from '../application/booking.use-cases';
import {
  CreateHoldUseCase,
  CreateQuoteUseCase,
  GetHoldUseCase,
  GetQuoteUseCase,
  ReleaseHoldUseCase,
} from '../application/quote-hold.use-cases';
import { ListReconciliationItemsUseCase } from '../application/reconciliation.use-cases';
import {
  BookingEventPageDto,
  BookingPageDto,
  BookingReceiptViewDto,
  BookingViewDto,
  CancellationTermsViewDto,
  CreateAmendmentRequestDto,
  CreateBookingRequestDto,
  CreateCancellationRequestDto,
  CreateHoldRequestDto,
  CreateQuoteRequestDto,
  HoldViewDto,
  QuoteViewDto,
  ReconciliationItemPageDto,
  RecordStayProgressRequestDto,
} from './bookings.dto';
import {
  presentBooking,
  presentBookingEvent,
  presentCancellationTerms,
  presentHold,
  presentQuote,
  presentReceipt,
  presentReconciliationItem,
} from './presenters';

const BOOKING_CONCEALED = [404, 'No such booking, or not yours to see'] as const;
const INVALID = [422, 'VALIDATION_FAILED'] as const;
const PAYMENTS_OFF = [403, 'FEATURE_DISABLED while payments are switched off'] as const;
const STALE = [409, 'STALE_VERSION when the booking changed since you read it'] as const;

/**
 * Quotes, holds and bookings of short stays (BOOK-001 to BOOK-042). A quote
 * is a price and holds nothing; a hold sets the nights aside for a few
 * minutes; a booking is the stay, and is confirmed only when its payment is
 * verified by the provider, never by anything the client sends.
 */
@ApiTags('Bookings')
@Controller()
export class BookingsController {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly createQuote: CreateQuoteUseCase,
    private readonly getQuote: GetQuoteUseCase,
    private readonly createHold: CreateHoldUseCase,
    private readonly getHold: GetHoldUseCase,
    private readonly releaseHold: ReleaseHoldUseCase,
    private readonly createBooking: CreateBookingUseCase,
    private readonly getBooking: GetBookingUseCase,
    private readonly listMine: ListMyBookingsUseCase,
    private readonly listOrganization: ListOrganizationBookingsUseCase,
    private readonly listEvents: ListBookingEventsUseCase,
    private readonly getReceipt: GetReceiptUseCase,
    private readonly getTerms: GetCancellationTermsUseCase,
    private readonly cancel: CancelBookingUseCase,
    private readonly amend: AmendBookingUseCase,
    private readonly recordStay: RecordStayProgressUseCase,
    private readonly listReconciliation: ListReconciliationItemsUseCase,
  ) {}

  @Post('stay-quotes')
  @ApiSession()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Price a stay',
    description:
      'The server’s price for the dates and guests, itemised, with the cancellation policy it would be ' +
      'sold under (BOOK-001 to BOOK-007). A quote holds no inventory and is not a booking: the dates ' +
      'may be gone by the time it is held.',
  })
  @ApiCreatedResponse({ type: QuoteViewDto })
  @ApiErrors(
    [404, 'No such published short stay'],
    [409, 'UNIT_UNAVAILABLE; CAPACITY_EXCEEDED; NO_ACTIVE_RATE_PLAN'],
    [422, 'VALIDATION_FAILED; RESTRICTION_VIOLATED; OUTSIDE_BOOKABLE_HORIZON'],
  )
  async createStayQuote(
    @CurrentUser() subject: UserSubject,
    @Body() body: CreateQuoteRequestDto,
  ): Promise<QuoteView> {
    return presentQuote(await this.createQuote.execute(subject, body));
  }

  @Get('stay-quotes/:quoteId')
  @ApiSession()
  @ApiOperation({ summary: 'One of your quotes' })
  @ApiOkResponse({ type: QuoteViewDto })
  @ApiErrors([404, 'No such quote, or not yours'])
  async getStayQuote(
    @CurrentUser() subject: UserSubject,
    @Param('quoteId', uuidParam('quoteId')) quoteId: string,
  ): Promise<QuoteView> {
    return presentQuote(await this.getQuote.execute(subject, quoteId));
  }

  @Post('stay-holds')
  @ApiSession()
  @IdempotentRoute()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Hold a quote’s nights',
    description:
      'Sets the nights aside until `expiresAt`, or refuses: the database decides, and two guests racing ' +
      'for the last night cannot both have it (INV-A1). A hold is not a booking (BOOK-016).',
  })
  @ApiCreatedResponse({ type: HoldViewDto })
  @ApiErrors(
    [404, 'No such quote, or not yours'],
    [409, 'UNIT_UNAVAILABLE when the nights are gone; CONFLICT when the quote was already held'],
    [410, 'QUOTE_EXPIRED'],
    [422, 'VALIDATION_FAILED; RESTRICTION_VIOLATED; OUTSIDE_BOOKABLE_HORIZON'],
    [429, 'HOLD_LIMIT_REACHED'],
    PAYMENTS_OFF,
  )
  async createStayHold(
    @CurrentUser() subject: UserSubject,
    @Body() body: CreateHoldRequestDto,
  ): Promise<HoldView> {
    return presentHold(await this.createHold.execute(subject, body.quoteId), this.clock);
  }

  @Get('stay-holds/:holdId')
  @ApiSession()
  @ApiOperation({ summary: 'One of your holds, with the seconds it has left' })
  @ApiOkResponse({ type: HoldViewDto })
  @ApiErrors([404, 'No such hold, or not yours'])
  async getStayHold(
    @CurrentUser() subject: UserSubject,
    @Param('holdId', uuidParam('holdId')) holdId: string,
  ): Promise<HoldView> {
    return presentHold(await this.getHold.execute(subject, holdId), this.clock);
  }

  @Delete('stay-holds/:holdId')
  @ApiSession()
  @IdempotentRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Let a hold go',
    description:
      'Its nights go back now. A hold a booking waits on is cancelled through the booking.',
  })
  @ApiNoContentResponse()
  @ApiErrors(
    [404, 'No such hold, or not yours'],
    [409, 'CONFLICT when it has already ended; BOOKING_STATE_INVALID when a booking waits on it'],
  )
  async releaseStayHold(
    @CurrentUser() subject: UserSubject,
    @Param('holdId', uuidParam('holdId')) holdId: string,
  ): Promise<void> {
    await this.releaseHold.execute(subject, holdId);
  }

  @Post('bookings')
  @ApiSession()
  @IdempotentRoute()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Book a held stay',
    description:
      'A booking waiting for its payment, at the quote’s total, with the payment reference to complete ' +
      'it with. It is confirmed only when the provider’s verified payment arrives (BOOK-019, BOOK-020). ' +
      'An `acknowledgedTotal` that is not the server’s total is refused and logged (INV-B1).',
  })
  @ApiCreatedResponse({ type: BookingViewDto })
  @ApiErrors(
    [404, 'No such hold, or not yours'],
    [409, 'PRICE_MISMATCH; CONFLICT when the hold already has a booking'],
    [410, 'HOLD_EXPIRED'],
    INVALID,
    PAYMENTS_OFF,
  )
  async createStayBooking(
    @CurrentUser() subject: UserSubject,
    @Body() body: CreateBookingRequestDto,
  ): Promise<BookingView> {
    return presentBooking(await this.createBooking.execute(subject, body));
  }

  @Get('bookings/:bookingId')
  @ApiSession()
  @ApiOperation({ summary: 'A booking: its guest’s, its organizations’, or support’s to see' })
  @ApiOkResponse({ type: BookingViewDto })
  @ApiErrors(BOOKING_CONCEALED)
  async getStayBooking(
    @CurrentUser() subject: UserSubject,
    @Param('bookingId', uuidParam('bookingId')) bookingId: string,
  ): Promise<BookingView> {
    return presentBooking(await this.getBooking.execute(subject, bookingId));
  }

  @Get('me/bookings')
  @ApiSession()
  @ApiOperation({ summary: 'Your bookings, newest first' })
  @ApiOkResponse({ type: BookingPageDto })
  @ApiErrors(INVALID)
  async listMyBookings(
    @CurrentUser() subject: UserSubject,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<BookingView>> {
    const page = await this.listMine.execute(subject, query);
    return { items: page.items.map(presentBooking), pageInfo: page.pageInfo };
  }

  @Get('organizations/:organizationId/bookings')
  @ApiSession()
  @ApiOperation({ summary: 'The stays an organization sold, newest first' })
  @ApiOkResponse({ type: BookingPageDto })
  @ApiErrors([404, 'No such organization, or not yours'], INVALID)
  async listOrganizationBookings(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<BookingView>> {
    const page = await this.listOrganization.execute(subject, organizationId, query);
    return { items: page.items.map(presentBooking), pageInfo: page.pageInfo };
  }

  @Get('bookings/:bookingId/events')
  @ApiSession()
  @ApiOperation({ summary: 'Every change to a booking, oldest first (BOOK-025)' })
  @ApiOkResponse({ type: BookingEventPageDto })
  @ApiErrors(BOOKING_CONCEALED, INVALID)
  async listBookingEvents(
    @CurrentUser() subject: UserSubject,
    @Param('bookingId', uuidParam('bookingId')) bookingId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<BookingEventView>> {
    const page = await this.listEvents.execute(subject, bookingId, query);
    return { items: page.items.map(presentBookingEvent), pageInfo: page.pageInfo };
  }

  @Get('bookings/:bookingId/receipt')
  @ApiSession()
  @ApiOperation({
    summary: 'A booking’s receipt',
    description: 'Rebuilt from the booking’s own snapshot and nothing else (RATE-033).',
  })
  @ApiOkResponse({ type: BookingReceiptViewDto })
  @ApiErrors(BOOKING_CONCEALED)
  async getBookingReceipt(
    @CurrentUser() subject: UserSubject,
    @Param('bookingId', uuidParam('bookingId')) bookingId: string,
  ): Promise<BookingReceiptView> {
    return presentReceipt(await this.getReceipt.execute(subject, bookingId));
  }

  @Get('bookings/:bookingId/cancellation-terms')
  @ApiSession()
  @ApiOperation({
    summary: 'What cancelling now would refund',
    description:
      'Itemised, under the policy captured on the booking, with each tier’s last day on the property’s ' +
      'calendar (BOOK-035). A host or the platform cancelling refunds everything paid.',
  })
  @ApiOkResponse({ type: CancellationTermsViewDto })
  @ApiErrors(BOOKING_CONCEALED)
  async getCancellationTerms(
    @CurrentUser() subject: UserSubject,
    @Param('bookingId', uuidParam('bookingId')) bookingId: string,
  ): Promise<CancellationTermsView> {
    const { booking, terms } = await this.getTerms.execute(subject, bookingId);
    return presentCancellationTerms(booking, terms);
  }

  @Post('bookings/:bookingId/cancellations')
  @ApiSession()
  @IdempotentRoute()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Cancel a booking',
    description:
      'The nights go back at once (BOOK-036). The guest is refunded under the captured policy; a host or ' +
      'the platform refunds in full. A payment still processing is never refunded on trust: it goes to ' +
      'reconciliation (BOOK-041). Returns the cancelled booking.',
  })
  @ApiCreatedResponse({ type: BookingViewDto })
  @ApiErrors(
    BOOKING_CONCEALED,
    [409, 'BOOKING_STATE_INVALID; STALE_VERSION'],
    [422, 'VALIDATION_FAILED; CANCELLATION_NOT_PERMITTED once the stay has ended'],
  )
  async cancelBooking(
    @CurrentUser() subject: UserSubject,
    @Param('bookingId', uuidParam('bookingId')) bookingId: string,
    @Body() body: CreateCancellationRequestDto,
  ): Promise<BookingView> {
    return presentBooking(await this.cancel.execute(subject, bookingId, body));
  }

  @Post('bookings/:bookingId/amendments')
  @ApiSession()
  @IdempotentRoute()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Change a confirmed stay’s dates',
    description:
      'The new nights are taken before the old are given back, and if any cannot be had nothing changes ' +
      '(INV-A6). Priced as a new stay under the captured cancellation policy. A cheaper stay refunds the ' +
      'difference under that policy; a dearer one is refused until the difference can be taken.',
  })
  @ApiCreatedResponse({ type: BookingViewDto })
  @ApiErrors(
    BOOKING_CONCEALED,
    [
      409,
      'UNIT_UNAVAILABLE; AMENDMENT_REQUIRES_PAYMENT; NO_ACTIVE_RATE_PLAN; BOOKING_STATE_INVALID',
    ],
    STALE,
    [422, 'VALIDATION_FAILED; RESTRICTION_VIOLATED; OUTSIDE_BOOKABLE_HORIZON'],
  )
  async amendBooking(
    @CurrentUser() subject: UserSubject,
    @Param('bookingId', uuidParam('bookingId')) bookingId: string,
    @Body() body: CreateAmendmentRequestDto,
  ): Promise<BookingView> {
    return presentBooking(await this.amend.execute(subject, bookingId, body));
  }

  @Post('bookings/:bookingId/stay-progress')
  @ApiSession()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Record that the guest arrived, did not, or left',
    description:
      'By the front desk of either organization, never before the arrival date on the property’s clock ' +
      '(BOOK-024, BOOK-027). Returns the booking.',
  })
  @ApiCreatedResponse({ type: BookingViewDto })
  @ApiErrors(BOOKING_CONCEALED, [409, 'BOOKING_STATE_INVALID; STALE_VERSION'], INVALID)
  async recordStayProgress(
    @CurrentUser() subject: UserSubject,
    @Param('bookingId', uuidParam('bookingId')) bookingId: string,
    @Body() body: RecordStayProgressRequestDto,
  ): Promise<BookingView> {
    return presentBooking(await this.recordStay.execute(subject, bookingId, body));
  }

  @Get('reconciliation-items')
  @ApiSession()
  @ApiOperation({
    summary: 'Money and bookings that disagree, for finance',
    description:
      'A payment after its hold lapsed, an amount that was not the total, a cancellation while payment ' +
      'was uncertain (BOOK-013, BOOK-041, INV-B5). Newest first.',
  })
  @ApiOkResponse({ type: ReconciliationItemPageDto })
  @ApiErrors([403, 'FORBIDDEN'], INVALID)
  async listReconciliationItems(
    @CurrentUser() subject: UserSubject,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<ReconciliationItemView>> {
    const page = await this.listReconciliation.execute(subject, query);
    return { items: page.items.map(presentReconciliationItem), pageInfo: page.pageInfo };
  }
}
