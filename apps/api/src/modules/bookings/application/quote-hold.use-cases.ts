import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import {
  ErrorCode,
  HoldStatus,
  ListingIntent,
  type CreateQuoteRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { runSerializableWithRetry } from '@/common/database/transaction';
import { AppError, notFound } from '@/common/errors/app-error';
import { APP_CONFIG, guestPaymentsEnabled, type AppConfig } from '@/config/app-config';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { ListingDirectory, type ListingFacts } from '@/modules/listings/public';
import { PlatformSettings } from '@/modules/settings/public';
import {
  StayCheck,
  StayPricer,
  StayUnits,
  checkStayDates,
  type SellableUnit,
} from '@/modules/rates/public';
import { StayHoldEntity, StayQuoteEntity } from '../infrastructure/booking.entities';
import { Allocations, HoldEndings, liveHoldCount, unitUnavailable } from './booking-support';
import { LapsedClaims } from './reservation-support';

/**
 * How many times a hold, booking, payment or cancellation runs again after
 * the database aborts it as unserializable. Contention on one unit's last
 * night is exactly when that happens, so it is generous; every attempt
 * re-reads everything.
 */
export const STAY_RETRY_ATTEMPTS = 10;

/** The dormant guest-payment path (ADR-0010), refused while it is switched off. */
export function ensureGuestPaymentsEnabled(config: AppConfig): void {
  if (!guestPaymentsEnabled(config)) {
    throw new AppError(
      ErrorCode.FEATURE_DISABLED,
      'Guests do not pay through the platform: a stay is reserved for free and settled with the host.',
    );
  }
}

/** A short stay that anyone may book now: published, and naming its unit. */
export async function bookableListing(
  manager: EntityManager,
  listings: ListingDirectory,
  listingId: string,
): Promise<(ListingFacts & { readonly unitId: string }) | null> {
  const listing = await listings.facts(manager, listingId);
  if (
    !listing ||
    listing.intent !== ListingIntent.ShortStay ||
    listing.unitId === null ||
    !(await listings.isPublic(manager, listingId))
  ) {
    return null;
  }
  return { ...listing, unitId: listing.unitId };
}

/**
 * `POST /stay-quotes`. A price for a window, computed here and nowhere else
 * (BOOK-001 to BOOK-007). It reads the calendar as it stands, which is all
 * a quote promises (RATE-021): a quote holds no inventory, and says so.
 */
@Injectable()
export class CreateQuoteUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly listings: ListingDirectory,
    private readonly units: StayUnits,
    private readonly check: StayCheck,
    private readonly pricer: StayPricer,
    private readonly claims: LapsedClaims,
  ) {}

  async execute(subject: UserSubject, input: CreateQuoteRequest): Promise<StayQuoteEntity> {
    return this.dataSource.transaction(async (manager) => {
      const listing = await bookableListing(manager, this.listings, input.listingId);
      if (!listing) {
        throw notFound('Listing');
      }
      this.authorization.ensure(subject, Action.StayQuoteCreate, {
        type: 'listing',
        organizationId: listing.organizationId,
      });
      const unit = await this.sellableUnit(manager, listing.unitId);
      const now = this.clock.now();
      checkStayDates(input, this.units.today(unit, now));
      if (unit.maxOccupancy !== null && input.guests > unit.maxOccupancy) {
        throw new AppError(
          ErrorCode.CAPACITY_EXCEEDED,
          `This unit sleeps at most ${unit.maxOccupancy}.`,
        );
      }
      // BOOK-012, BOOK-045: a lapsed hold or request stops holding when the next request wants its nights.
      await this.claims.releaseLapsed(manager, { now, unitId: unit.id, stay: input });
      await this.check.ensure(manager, unit, input, now, true);
      const { plan, policy, snapshot } = await this.pricer.price(manager, unit, input);
      const quote: StayQuoteEntity = {
        id: randomUUID(),
        guestUserId: subject.userId,
        listingId: listing.id,
        unitId: unit.id,
        ratePlanId: plan.id,
        ratePlanVersion: plan.version,
        cancellationPolicyId: policy.id,
        arrivalDate: input.arrival,
        departureDate: input.departure,
        guests: input.guests,
        currency: snapshot.currency,
        totalMinor: String(snapshot.total.amountMinor),
        snapshot,
        createdAt: now,
        expiresAt: new Date(now.getTime() + this.config.domain.quoteTtlSeconds * 1000),
      };
      await manager.getRepository(StayQuoteEntity).insert(quote);
      return quote;
    });
  }

  private async sellableUnit(manager: EntityManager, unitId: string): Promise<SellableUnit> {
    const unit = this.units.sellable(await this.units.get(manager, unitId));
    if (unit.archived) {
      throw unitUnavailable();
    }
    return unit;
  }
}

/** `GET /stay-quotes/{quoteId}`: the guest's own. */
@Injectable()
export class GetQuoteUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, quoteId: string): Promise<StayQuoteEntity> {
    const quote = await this.dataSource
      .getRepository(StayQuoteEntity)
      .findOne({ where: { id: quoteId } });
    if (!quote) {
      throw notFound('Quote');
    }
    this.authorization.ensure(subject, Action.StayQuoteRead, {
      type: 'user',
      id: quote.guestUserId,
    });
    return quote;
  }
}

/**
 * `POST /stay-holds`. The quote's nights, set aside for a short while
 * (BOOK-009 to BOOK-016). Free: a hold leads to a free reservation (ADR-0010),
 * so nothing here waits on payments being switched on. In one serializable transaction it re-checks the
 * quote, the guest's other holds, the listing and the restrictions, then
 * inserts the allocation, which the database refuses if any night is gone
 * (RATE-021, INV-A1). Nothing in this class decides that a night is free.
 */
@Injectable()
export class CreateHoldUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly listings: ListingDirectory,
    private readonly units: StayUnits,
    private readonly check: StayCheck,
    private readonly allocations: Allocations,
    private readonly claims: LapsedClaims,
    private readonly settings: PlatformSettings,
  ) {}

  async execute(subject: UserSubject, quoteId: string): Promise<StayHoldEntity> {
    return runSerializableWithRetry(
      this.dataSource,
      async (manager) => {
        const quote = await manager
          .getRepository(StayQuoteEntity)
          .findOne({ where: { id: quoteId } });
        if (!quote) {
          throw notFound('Quote');
        }
        this.authorization.ensure(subject, Action.StayHoldCreate, {
          type: 'user',
          id: quote.guestUserId,
        });
        const now = this.clock.now();
        if (quote.expiresAt <= now) {
          throw new AppError(ErrorCode.QUOTE_EXPIRED, 'This quote has expired: ask for a new one.');
        }
        const holds = manager.getRepository(StayHoldEntity);
        if (await holds.exists({ where: { quoteId: quote.id } })) {
          throw new AppError(
            ErrorCode.CONFLICT,
            'This quote has already been held. Ask for a new quote to hold the dates again.',
          );
        }
        // BOOK-014: the limit and the hold's life in force now (ADM-028).
        const holdLimit = await this.settings.wholeNumber('bookings.hold_limit_per_guest', manager);
        if ((await liveHoldCount(manager, quote.guestUserId, now)) >= holdLimit) {
          throw new AppError(
            ErrorCode.HOLD_LIMIT_REACHED,
            `At most ${holdLimit} holds at once. Release one, or let it lapse.`,
          );
        }
        const holdSeconds = await this.settings.wholeNumber('bookings.hold_ttl_seconds', manager);
        if (!(await bookableListing(manager, this.listings, quote.listingId))) {
          throw unitUnavailable();
        }
        const unit = this.units.sellable(await this.units.get(manager, quote.unitId));
        if (unit.archived) {
          throw unitUnavailable();
        }
        const stay = { arrival: quote.arrivalDate, departure: quote.departureDate };
        await this.claims.releaseLapsed(manager, { now, unitId: unit.id, stay });
        // BOOK-009: the restrictions and the horizon as they stand now. The
        // counts are the allocation's to decide, below.
        await this.check.ensure(manager, unit, stay, now, false);
        const hold: StayHoldEntity = {
          id: randomUUID(),
          quoteId: quote.id,
          guestUserId: quote.guestUserId,
          listingId: quote.listingId,
          unitId: unit.id,
          arrivalDate: stay.arrival,
          departureDate: stay.departure,
          status: HoldStatus.Active,
          createdAt: now,
          expiresAt: new Date(now.getTime() + holdSeconds * 1000),
          endedAt: null,
        };
        await holds.insert(hold);
        await this.allocations.hold(manager, {
          unitId: unit.id,
          holdId: hold.id,
          arrival: stay.arrival,
          departure: stay.departure,
          at: now,
        });
        return hold;
      },
      { maxAttempts: STAY_RETRY_ATTEMPTS, refusal: unitUnavailable },
    );
  }
}

/** `GET /stay-holds/{holdId}`: the guest's own. */
@Injectable()
export class GetHoldUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, holdId: string): Promise<StayHoldEntity> {
    const hold = await this.dataSource
      .getRepository(StayHoldEntity)
      .findOne({ where: { id: holdId } });
    if (!hold) {
      throw notFound('Hold');
    }
    this.authorization.ensure(subject, Action.StayHoldRead, { type: 'user', id: hold.guestUserId });
    return hold;
  }
}

/**
 * `DELETE /stay-holds/{holdId}`: the guest lets the dates go now, rather
 * than at expiry. A hold a booking is waiting on is cancelled through the
 * booking instead, so its payment is accounted for.
 */
@Injectable()
export class ReleaseHoldUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly holds: HoldEndings,
  ) {}

  async execute(subject: UserSubject, holdId: string): Promise<void> {
    await runSerializableWithRetry(
      this.dataSource,
      async (manager) => {
        const hold = await manager.getRepository(StayHoldEntity).findOne({ where: { id: holdId } });
        if (!hold) {
          throw notFound('Hold');
        }
        this.authorization.ensure(subject, Action.StayHoldRelease, {
          type: 'user',
          id: hold.guestUserId,
        });
        if (hold.status !== HoldStatus.Active) {
          throw new AppError(ErrorCode.CONFLICT, 'This hold has already ended.');
        }
        const now = this.clock.now();
        if (hold.expiresAt <= now) {
          await this.holds.end(manager, hold, HoldStatus.Expired, now);
          return;
        }
        if (await this.bookingWaits(manager, hold.id)) {
          throw new AppError(
            ErrorCode.BOOKING_STATE_INVALID,
            'A booking is waiting on this hold: cancel the booking instead.',
          );
        }
        await this.holds.end(manager, hold, HoldStatus.Released, now);
      },
      { maxAttempts: STAY_RETRY_ATTEMPTS },
    );
  }

  private async bookingWaits(manager: EntityManager, holdId: string): Promise<boolean> {
    return (await this.holds.waitingBooking(manager, holdId)) !== null;
  }
}
