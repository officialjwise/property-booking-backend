import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  AuditAction,
  BookingActor,
  BookingEventType,
  BookingListSort,
  BookingStatus,
  ErrorCode,
  HoldStatus,
  PaymentCollection,
  PaymentIntentStatus,
  PaymentState,
  PlatformRole,
  isUuid,
  type BookingListQuery,
  type CreateBookingRequest,
  type CursorPage,
  type CursorPageQuery,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager, type SelectQueryBuilder } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { runSerializableWithRetry } from '@/common/database/transaction';
import { AppError, notFound } from '@/common/errors/app-error';
import { startingWith } from '@/common/database/text-match';
import { invalidCursor, pageLimit } from '@/common/pagination/cursor';
import {
  chooseOrder,
  newestFirst,
  orderedPage,
  toOrderedPage,
  type ListOrder,
} from '@/common/pagination/ordered-page';
import { APP_CONFIG, guestPaymentsEnabled, type AppConfig } from '@/config/app-config';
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
import { PlatformSettings } from '@/modules/settings/public';
import { BookingTables } from '../infrastructure/booking-tables';
import {
  BookingEventEntity,
  PaymentIntentEntity,
  StayHoldEntity,
  StayQuoteEntity,
  type BookingEntity,
} from '../infrastructure/booking.entities';
import { BookingRecords, type BookingRecord } from './booking-records';
import { Allocations, bookingResource, stayInventoryScope } from './booking-support';
import { STAY_RETRY_ATTEMPTS } from './quote-hold.use-cases';
import { ReservationNotices } from './reservation-support';

export type { BookingRecord };

export const STAFF_READERS = [
  PlatformRole.Administrator,
  PlatformRole.SupportAgent,
  PlatformRole.FinanceOperator,
];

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
 * `POST /bookings`. A free reservation made from a live hold (ADR-0010,
 * BOOK-043): nothing is charged, and it is `requested` until the listing
 * organization accepts or declines it, or its deadline passes. The hold's
 * allocation becomes the booking's in this transaction, so its nights are
 * never unclaimed between the two (BOOK-021). The total shown is the
 * quote's, computed on the server; a client that names a different one is
 * refused, and the refusal is audited (BOOK-005, INV-B1).
 *
 * With `FEATURE_GUEST_PAYMENTS` on, which production refuses, it is the
 * dormant guest-payment path instead: a booking waiting for a payment that
 * only a verified provider event confirms (BOOK-019, BOOK-020, withdrawn).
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
    private readonly allocations: Allocations,
    private readonly notices: ReservationNotices,
    private readonly records: BookingRecords,
    private readonly settings: PlatformSettings,
  ) {}

  async execute(subject: UserSubject, input: CreateBookingRequest): Promise<BookingRecord> {
    const outcome = await runSerializableWithRetry(
      this.dataSource,
      async (manager) => this.create(manager, subject, input),
      { maxAttempts: STAY_RETRY_ATTEMPTS },
    );
    if (outcome.kind === 'created') {
      return this.records.of(this.dataSource.manager, outcome.booking);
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
    | { kind: 'created'; booking: BookingEntity }
    | { kind: 'mismatch'; totalMinor: number; currency: string }
  > {
    // Locked: the sweeper ending this hold at the same moment waits for this
    // transaction, or this one for it, and only one of them has the hold.
    const hold = await manager
      .getRepository(StayHoldEntity)
      .findOne({ where: { id: input.holdId }, lock: { mode: 'pessimistic_write' } });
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
    const guestPays = guestPaymentsEnabled(this.config);
    if (guestPays && totalMinor <= 0) {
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
    // BOOK-045: the response time in force when the request is made (ADM-028).
    const responseHours = guestPays
      ? null
      : await this.settings.wholeNumber('reservations.response_hours', manager);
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
      status: guestPays ? BookingStatus.PendingPayment : BookingStatus.Requested,
      exclusive: false,
      arrivalDate: hold.arrivalDate,
      departureDate: hold.departureDate,
      guests: quote.guests,
      timeZone: quote.snapshot.timeZone,
      currency: quote.currency,
      totalMinor: quote.totalMinor,
      paidMinor: '0',
      refundedMinor: '0',
      paymentState: guestPays ? PaymentState.AwaitingPayment : PaymentState.NotTaken,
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
      collection: guestPays ? PaymentCollection.Platform : PaymentCollection.OffPlatform,
      respondBy:
        responseHours === null ? null : new Date(now.getTime() + responseHours * 3_600_000),
      decidedAt: null,
      decidedByUserId: null,
      decisionReason: null,
    };
    await BookingTables.bookings.insert(
      manager,
      OrganizationScope.forSystem('stay-inventory', [booking.organizationId]),
      booking,
    );
    if (!guestPays) {
      await this.request(manager, subject, hold, booking, now);
      return { kind: 'created', booking };
    }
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
    return { kind: 'created', booking };
  }

  /**
   * BOOK-043: the free reservation's part. The hold's allocation becomes the
   * booking's in place and the hold ends, converted, in the same transaction:
   * the nights pass from one claim to the other with no moment unclaimed, and
   * from here they are held by the request, until its deadline, not by the
   * hold's few minutes.
   */
  private async request(
    manager: EntityManager,
    subject: UserSubject,
    hold: StayHoldEntity,
    booking: BookingEntity,
    now: Date,
  ): Promise<void> {
    await this.allocations.book(manager, hold.id, booking.id);
    await manager
      .getRepository(StayHoldEntity)
      .update(
        { id: hold.id, status: HoldStatus.Active },
        { status: HoldStatus.Converted, endedAt: now },
      );
    await manager.getRepository(BookingEventEntity).insert({
      id: randomUUID(),
      bookingId: booking.id,
      bookingVersion: 1,
      type: BookingEventType.Created,
      fromStatus: null,
      toStatus: BookingStatus.Requested,
      actor: BookingActor.Guest,
      actorUserId: subject.userId,
      reason: 'Requested from a hold. Nothing is charged; the listing organization answers it.',
      details: {
        holdId: hold.id,
        quoteId: booking.quoteId,
        respondBy: booking.respondBy!.toISOString(),
      },
      occurredAt: now,
    });
    await this.notices.requested(manager, booking);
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
    private readonly records: BookingRecords,
  ) {}

  async execute(subject: UserSubject, bookingId: string): Promise<BookingRecord> {
    return this.dataSource.transaction(async (manager) =>
      this.records.of(
        manager,
        await readableBooking(manager, this.authorization, subject, bookingId),
      ),
    );
  }
}

/** `GET /me/bookings`: the guest's own, newest first unless sorted otherwise. */
@Injectable()
export class ListMyBookingsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly records: BookingRecords,
  ) {}

  async execute(subject: UserSubject, query: BookingListQuery): Promise<CursorPage<BookingRecord>> {
    this.authorization.ensure(subject, Action.BookingListOwn, { type: 'user', id: subject.userId });
    return this.dataSource.transaction(async (manager) => {
      const builder = BookingTables.bookings
        .createQueryBuilder(manager, stayInventoryScope(), 'booking')
        .andWhere('booking.guestUserId = :guestUserId', { guestUserId: subject.userId });
      return page(this.records, manager, builder, query);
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
    private readonly records: BookingRecords,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    query: BookingListQuery,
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
      return page(this.records, manager, builder, query);
    });
  }
}

/** The orders a reservation list offers; the first is the default. */
const BOOKING_ORDERS: readonly ListOrder<BookingEntity>[] = [
  newestFirst<BookingEntity>(),
  {
    name: BookingListSort.ArrivalAscending,
    property: 'arrivalDate',
    direction: 'ASC',
    type: 'date',
    valueOf: (row) => row.arrivalDate,
  },
  {
    name: BookingListSort.ArrivalDescending,
    property: 'arrivalDate',
    direction: 'DESC',
    type: 'date',
    valueOf: (row) => row.arrivalDate,
  },
];

/**
 * A reservation list's filters, on a builder already scoped to whose they
 * are. Several statuses mean any of them; different filters all apply.
 */
function filterBookings(
  builder: SelectQueryBuilder<BookingEntity>,
  query: BookingListQuery,
): SelectQueryBuilder<BookingEntity> {
  if (query.status !== undefined) {
    builder.andWhere('booking.status IN (:...statuses)', { statuses: query.status });
  }
  if (query.arrivalFrom !== undefined) {
    builder.andWhere('booking.arrivalDate >= :arrivalFrom', { arrivalFrom: query.arrivalFrom });
  }
  if (query.arrivalUntil !== undefined) {
    builder.andWhere('booking.arrivalDate < :arrivalUntil', { arrivalUntil: query.arrivalUntil });
  }
  if (query.departureFrom !== undefined) {
    builder.andWhere('booking.departureDate >= :departureFrom', {
      departureFrom: query.departureFrom,
    });
  }
  if (query.departureUntil !== undefined) {
    builder.andWhere('booking.departureDate < :departureUntil', {
      departureUntil: query.departureUntil,
    });
  }
  if (query.listingId !== undefined) {
    builder.andWhere('booking.listingId = :listingId', { listingId: query.listingId });
  }
  if (query.query !== undefined) {
    if (isUuid(query.query)) {
      builder.andWhere('booking.id = :bookingId', { bookingId: query.query });
    } else {
      builder.andWhere('booking.reference ILIKE :reference', {
        reference: startingWith(query.query),
      });
    }
  }
  return builder;
}

async function page(
  records: BookingRecords,
  manager: EntityManager,
  builder: SelectQueryBuilder<BookingEntity>,
  query: BookingListQuery,
): Promise<CursorPage<BookingRecord>> {
  const order = chooseOrder(query.sort, BOOKING_ORDERS);
  const rows = await orderedPage(filterBookings(builder, query), 'booking', order, query).getMany();
  const bookings = toOrderedPage(rows, query, order, (row) => row);
  return { items: await records.ofEach(manager, bookings.items), pageInfo: bookings.pageInfo };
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
