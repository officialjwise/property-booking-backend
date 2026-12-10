import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  AuditAction,
  BookingActor,
  BookingEventType,
  BookingStatus,
  ErrorCode,
  HoldStatus,
  PaymentIntentStatus,
  PaymentState,
  PlatformRole,
  type CreateBookingRequest,
  type RefundStatus,
  type CursorPage,
  type CursorPageQuery,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { runSerializableWithRetry } from '@/common/database/transaction';
import { AppError, notFound } from '@/common/errors/app-error';
import { invalidCursor, keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { bookingFigures, type BookingFigures } from '@/modules/ledger/public';
import { ListingDirectory } from '@/modules/listings/public';
import { scopeOf, withCurrentMemberships } from '@/modules/organizations/public';
import { StayUnits, bookingReference } from '@/modules/rates/public';
import { PAYMENT_GATEWAY, type PaymentGateway } from '@/modules/payments/public';
import { BookingTables } from '../infrastructure/booking-tables';
import {
  BookingEventEntity,
  PaymentIntentEntity,
  RefundEntity,
  StayHoldEntity,
  StayQuoteEntity,
  type BookingEntity,
} from '../infrastructure/booking.entities';
import { bookingResource, stayInventoryScope } from './booking-support';
import { STAY_RETRY_ATTEMPTS, ensurePaymentsEnabled } from './quote-hold.use-cases';

/** A booking with the payment the guest completes it with. */
export interface BookingRecord {
  readonly booking: BookingEntity;
  readonly intent: PaymentIntentEntity | null;
  /** What its cancellation refunded, when it was cancelled with a refund; otherwise null. */
  readonly cancellationRefundMinor: number | null;
  /** Where that refund stands: requested, settled, or handed to finance. */
  readonly cancellationRefundStatus: RefundStatus | null;
  /** Its money as the ledger records it (PAY-056). */
  readonly figures: BookingFigures;
}

/** A booking just made: nothing captured, nothing owed back. */
const NO_MONEY: BookingFigures = { paidMinor: 0, refundOwedMinor: 0, refundSettledMinor: 0 };

const CANCELLED_STATUSES: readonly BookingStatus[] = [
  BookingStatus.CancelledByGuest,
  BookingStatus.CancelledByHost,
  BookingStatus.CancelledByPlatform,
];

const STAFF_READERS = [
  PlatformRole.Administrator,
  PlatformRole.SupportAgent,
  PlatformRole.FinanceOperator,
];

export async function withIntent(
  manager: EntityManager,
  booking: BookingEntity,
): Promise<BookingRecord> {
  const intent = await manager
    .getRepository(PaymentIntentEntity)
    .findOne({ where: { bookingId: booking.id } });
  const figures = await bookingFigures(manager, booking.id, booking.currency);
  if (!CANCELLED_STATUSES.includes(booking.status)) {
    return {
      booking,
      intent,
      cancellationRefundMinor: null,
      cancellationRefundStatus: null,
      figures,
    };
  }
  const refund = await manager
    .getRepository(RefundEntity)
    .createQueryBuilder('refund')
    .innerJoin(BookingEventEntity, 'event', 'event.id = refund.bookingEventId')
    .where('refund.bookingId = :bookingId', { bookingId: booking.id })
    .andWhere('event.type = :cancelled', { cancelled: BookingEventType.Cancelled })
    .getOne();
  return {
    booking,
    intent,
    cancellationRefundMinor: refund ? Number(refund.amountMinor) : null,
    cancellationRefundStatus: refund ? refund.status : null,
    figures,
  };
}

/** A booking the subject may read, or not found. */
export async function readableBooking(
  manager: EntityManager,
  authorization: AuthorizationService,
  subject: UserSubject,
  bookingId: string,
): Promise<BookingEntity> {
  const booking = await BookingTables.bookings.findOne(manager, stayInventoryScope(), {
    id: bookingId,
  });
  if (!booking) {
    throw notFound('Booking');
  }
  const actor = await withCurrentMemberships(manager, subject);
  authorization.ensure(actor, Action.BookingRead, bookingResource(booking));
  return booking;
}

/**
 * `POST /bookings`. A booking made from a live hold, waiting for its
 * payment. It is not confirmed here and cannot be by anything the client
 * sends: only a verified payment event confirms it (BOOK-019, BOOK-020).
 * The total is the quote's, computed on the server; a client that names a
 * different one is refused, and the refusal is audited (BOOK-005, INV-B1).
 */
@Injectable()
export class CreateBookingUseCase {
  private readonly logger = new Logger(CreateBookingUseCase.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly listings: ListingDirectory,
    private readonly units: StayUnits,
  ) {}

  async execute(subject: UserSubject, input: CreateBookingRequest): Promise<BookingRecord> {
    ensurePaymentsEnabled(this.config);
    const outcome = await runSerializableWithRetry(
      this.dataSource,
      async (manager) => this.create(manager, subject, input),
      STAY_RETRY_ATTEMPTS,
    );
    if (outcome.kind === 'created') {
      return outcome.record;
    }
    // Recorded on its own: the attempt itself made nothing to roll back into.
    await this.audit.record({
      action: AuditAction.StayPriceRejected,
      actorType: 'user',
      actorId: subject.userId,
      targetType: 'stay_hold',
      targetId: input.holdId,
      metadata: {
        acknowledgedMinor: input.acknowledgedTotal?.amountMinor ?? null,
        acknowledgedCurrency: input.acknowledgedTotal?.currency ?? null,
        totalMinor: outcome.totalMinor,
        currency: outcome.currency,
      },
    });
    this.logger.warn(
      `Refused a booking whose acknowledged total differed from the quote (hold ${input.holdId})`,
    );
    throw new AppError(
      ErrorCode.PRICE_MISMATCH,
      'That is not the total for this stay. The server’s total is the only one: read it from the quote.',
    );
  }

  private async create(
    manager: EntityManager,
    subject: UserSubject,
    input: CreateBookingRequest,
  ): Promise<
    | { kind: 'created'; record: BookingRecord }
    | { kind: 'mismatch'; totalMinor: number; currency: string }
  > {
    const hold = await manager
      .getRepository(StayHoldEntity)
      .findOne({ where: { id: input.holdId } });
    if (!hold) {
      throw notFound('Hold');
    }
    this.authorization.ensure(subject, Action.BookingCreate, {
      type: 'user',
      id: hold.guestUserId,
    });
    const now = this.clock.now();
    if (hold.status !== HoldStatus.Active || hold.expiresAt <= now) {
      throw new AppError(
        ErrorCode.HOLD_EXPIRED,
        'This hold has ended: its dates are no longer set aside.',
      );
    }
    if (await BookingTables.bookings.findOne(manager, stayInventoryScope(), { holdId: hold.id })) {
      throw new AppError(ErrorCode.CONFLICT, 'This hold already has a booking.');
    }
    const quote = await manager
      .getRepository(StayQuoteEntity)
      .findOneOrFail({ where: { id: hold.quoteId } });
    const totalMinor = Number(quote.totalMinor);
    const acknowledged = input.acknowledgedTotal;
    if (
      acknowledged !== undefined &&
      (acknowledged.amountMinor !== totalMinor || acknowledged.currency !== quote.currency)
    ) {
      return { kind: 'mismatch', totalMinor, currency: quote.currency };
    }
    if (totalMinor <= 0) {
      throw new AppError(
        ErrorCode.CONFLICT,
        'A stay with nothing to pay cannot be confirmed by a payment.',
      );
    }
    const listing = await this.listings.facts(manager, hold.listingId);
    const unit = await this.units.get(manager, hold.unitId);
    if (!listing) {
      throw notFound('Listing');
    }
    const booking: BookingEntity = {
      id: randomUUID(),
      reference: await this.unusedReference(manager),
      organizationId: listing.organizationId,
      hostOrganizationId: unit.organizationId,
      listingId: listing.id,
      propertyId: unit.propertyId,
      unitId: unit.id,
      guestUserId: hold.guestUserId,
      holdId: hold.id,
      quoteId: quote.id,
      status: BookingStatus.PendingPayment,
      exclusive: false,
      arrivalDate: hold.arrivalDate,
      departureDate: hold.departureDate,
      guests: quote.guests,
      timeZone: quote.snapshot.timeZone,
      currency: quote.currency,
      totalMinor: quote.totalMinor,
      paidMinor: '0',
      refundedMinor: '0',
      paymentState: PaymentState.AwaitingPayment,
      priceSnapshot: quote.snapshot,
      listingTitle: listing.title,
      confirmedAt: null,
      cancelledAt: null,
      cancelledBy: null,
      cancelledByUserId: null,
      cancellationReason: null,
      cancelledOn: null,
      createdAt: now,
      updatedAt: now,
      version: 1,
    };
    await BookingTables.bookings.insert(
      manager,
      OrganizationScope.forSystem('stay-inventory', [booking.organizationId]),
      booking,
    );
    await manager.getRepository(BookingEventEntity).insert({
      id: randomUUID(),
      bookingId: booking.id,
      bookingVersion: 1,
      type: BookingEventType.Created,
      fromStatus: null,
      toStatus: BookingStatus.PendingPayment,
      actor: BookingActor.Guest,
      actorUserId: subject.userId,
      reason: 'Booked from a hold, waiting for its payment.',
      details: { holdId: hold.id, quoteId: quote.id },
      occurredAt: now,
    });
    const { providerReference } = this.gateway.createIntent({
      bookingId: booking.id,
      amountMinor: totalMinor,
      currency: booking.currency,
    });
    const intent: PaymentIntentEntity = {
      id: randomUUID(),
      bookingId: booking.id,
      provider: this.gateway.provider,
      providerReference,
      amountMinor: booking.totalMinor,
      currency: booking.currency,
      status: PaymentIntentStatus.Created,
      createdAt: now,
      updatedAt: now,
    };
    await manager.getRepository(PaymentIntentEntity).insert(intent);
    return {
      kind: 'created',
      record: {
        booking,
        intent,
        cancellationRefundMinor: null,
        cancellationRefundStatus: null,
        figures: NO_MONEY,
      },
    };
  }

  /** BOOK-022: random, so nothing can be read from it; unique, by constraint as well as by look. */
  private async unusedReference(manager: EntityManager): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const reference = bookingReference((size) => randomBytes(size));
      const taken = await BookingTables.bookings.count(manager, stayInventoryScope(), {
        reference,
      });
      if (taken === 0) {
        return reference;
      }
    }
    throw new AppError(ErrorCode.CONFLICT, 'Could not issue a booking reference. Try again.');
  }
}

/** `GET /bookings/{bookingId}`. */
@Injectable()
export class GetBookingUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, bookingId: string): Promise<BookingRecord> {
    return this.dataSource.transaction(async (manager) =>
      withIntent(manager, await readableBooking(manager, this.authorization, subject, bookingId)),
    );
  }
}

/** `GET /me/bookings`: the guest's own, newest first. */
@Injectable()
export class ListMyBookingsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, query: CursorPageQuery): Promise<CursorPage<BookingRecord>> {
    this.authorization.ensure(subject, Action.BookingListOwn, { type: 'user', id: subject.userId });
    return this.dataSource.transaction(async (manager) => {
      const builder = BookingTables.bookings
        .createQueryBuilder(manager, stayInventoryScope(), 'booking')
        .andWhere('booking.guestUserId = :guestUserId', { guestUserId: subject.userId });
      return page(
        manager,
        await keysetPage(builder, 'booking', 'createdAt', query).getMany(),
        query,
      );
    });
  }
}

/**
 * `GET /organizations/{organizationId}/bookings`: the stays it sold and the
 * stays in its units, newest first.
 */
@Injectable()
export class ListOrganizationBookingsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<BookingRecord>> {
    return this.dataSource.transaction(async (manager) => {
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.BookingList, {
        type: 'organization',
        id: organizationId,
      });
      const builder = BookingTables.bookings.createQueryBuilder(
        manager,
        scopeOf(actor, STAFF_READERS).narrowTo(organizationId),
        'booking',
      );
      return page(
        manager,
        await keysetPage(builder, 'booking', 'createdAt', query).getMany(),
        query,
      );
    });
  }
}

async function page(
  manager: EntityManager,
  rows: BookingEntity[],
  query: CursorPageQuery,
): Promise<CursorPage<BookingRecord>> {
  const bookings = toCursorPage(
    rows,
    pageLimit(query),
    (row) => ({ at: row.createdAt, id: row.id }),
    (row) => row,
  );
  const items: BookingRecord[] = [];
  for (const booking of bookings.items) {
    items.push(await withIntent(manager, booking));
  }
  return { items, pageInfo: bookings.pageInfo };
}

/** A place in one booking's history: the last version read. Opaque to clients. */
function encodeVersionCursor(version: number): string {
  return Buffer.from(JSON.stringify({ v: version })).toString('base64url');
}

function decodeVersionCursor(cursor: string): number {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof parsed === 'object' && parsed !== null && 'v' in parsed) {
      const { v } = parsed;
      if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) {
        return v;
      }
    }
  } catch {
    // fall through to the uniform rejection
  }
  throw invalidCursor();
}

/**
 * `GET /bookings/{bookingId}/events`: every transition, in the order they
 * were made (BOOK-025). That order is the booking's version, which each
 * transition takes under the booking's lock and which is unique per booking
 * by constraint. A clock cannot give it: two transitions that race can
 * commit in the opposite order to the moments they read.
 */
@Injectable()
export class ListBookingEventsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    bookingId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<BookingEventEntity>> {
    return this.dataSource.transaction(async (manager) => {
      await readableBooking(manager, this.authorization, subject, bookingId);
      const builder = manager
        .getRepository(BookingEventEntity)
        .createQueryBuilder('event')
        .where('event.bookingId = :bookingId', { bookingId });
      if (query.cursor !== undefined) {
        builder.andWhere('event.bookingVersion > :after', {
          after: decodeVersionCursor(query.cursor),
        });
      }
      const limit = pageLimit(query);
      const rows = await builder
        .orderBy('event.bookingVersion', 'ASC')
        .limit(limit + 1)
        .getMany();
      const hasNextPage = rows.length > limit;
      const items = hasNextPage ? rows.slice(0, limit) : rows;
      return {
        items,
        pageInfo: {
          nextCursor: hasNextPage ? encodeVersionCursor(items.at(-1)!.bookingVersion) : null,
          hasNextPage,
          limit,
        },
      };
    });
  }
}

/** `GET /bookings/{bookingId}/receipt`: rebuilt from the booking's snapshot alone (RATE-033). */
@Injectable()
export class GetReceiptUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    bookingId: string,
  ): Promise<{ booking: BookingEntity; figures: BookingFigures }> {
    return this.dataSource.transaction(async (manager) => {
      const booking = await readableBooking(manager, this.authorization, subject, bookingId);
      return { booking, figures: await bookingFigures(manager, booking.id, booking.currency) };
    });
  }
}
