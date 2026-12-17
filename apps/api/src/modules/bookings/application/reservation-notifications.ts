import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  NotificationKind,
  NotificationSubjectType,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { OrganizationScope } from '@/modules/authorization/public';
import { IdentityEvent } from '@/modules/identity/public';
import { notify } from '@/modules/notifications/public';
import { OutboxHandlerRegistry, type OutboxEventEntity } from '@/modules/outbox/public';
import { BookingTables } from '../infrastructure/booking-tables';
import { RESERVATION_CANCELLED } from './reservation-support';

/** Each reservation event already goes to one person; what of it the app repeats. */
const TOLD: Readonly<Record<string, { kind: NotificationKind; details: readonly string[] }>> = {
  [IdentityEvent.ReservationRequested]: {
    kind: NotificationKind.ReservationRequested,
    details: ['reference', 'respondBy'],
  },
  [IdentityEvent.ReservationAmended]: {
    kind: NotificationKind.ReservationAmended,
    details: ['reference', 'arrival', 'departure', 'respondBy'],
  },
  [IdentityEvent.ReservationAccepted]: {
    kind: NotificationKind.ReservationAccepted,
    details: ['reference'],
  },
  [IdentityEvent.ReservationDeclined]: {
    kind: NotificationKind.ReservationDeclined,
    details: ['reference', 'reason'],
  },
  [IdentityEvent.ReservationExpired]: {
    kind: NotificationKind.ReservationExpired,
    details: ['reference'],
  },
  [RESERVATION_CANCELLED]: {
    kind: NotificationKind.ReservationCancelled,
    details: ['reference', 'cancelledBy'],
  },
};

/** The reservation notices, in the app as well as by email (BOOK-046, MSG-013). */
@Injectable()
export class ReservationNotifications implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly registry: OutboxHandlerRegistry,
  ) {}

  onModuleInit(): void {
    for (const eventType of Object.keys(TOLD)) {
      this.registry.registerFirst(eventType, (event) => this.handle(event));
    }
  }

  private async handle(event: OutboxEventEntity): Promise<void> {
    const { kind, details } = TOLD[event.eventType]!;
    const manager = this.dataSource.manager;
    const booking = await BookingTables.bookings.findOne(
      manager,
      OrganizationScope.forSystem('event-reaction'),
      { id: String(event.payload['bookingId']) },
    );
    if (!booking) {
      return;
    }
    await notify(manager, {
      userId: event.aggregateId,
      kind,
      subject: { type: NotificationSubjectType.Booking, id: booking.id },
      organizationId: booking.organizationId,
      details: Object.fromEntries(
        details.flatMap((name) => {
          const value = event.payload[name];
          return typeof value === 'string' ? [[name, value]] : [];
        }),
      ),
      sourceEventId: event.id,
      at: this.clock.now(),
    });
  }
}
