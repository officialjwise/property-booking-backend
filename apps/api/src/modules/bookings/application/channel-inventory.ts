import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { ErrorCode } from '@officialjwise/property-booking-contracts';
import { DataSource, Not } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { runSerializableWithRetry } from '@/common/database/transaction';
import { AppError } from '@/common/errors/app-error';
import { InventoryAllocationEntity } from '../infrastructure/booking.entities';
import { claimingInventory, stayRange, unitUnavailable } from './booking-support';
import { LapsedClaims } from './reservation-support';
import { STAY_RETRY_ATTEMPTS } from './quote-hold.use-cases';

export interface ChannelStay {
  readonly unitId: string;
  readonly arrival: string;
  readonly departure: string;
  /** The channel's own reference for the booking: one allocation per reference, ever. */
  readonly channelReference: string;
}

/**
 * INV-A7: a stay sold by a distribution channel takes its nights through
 * exactly the allocation a direct hold takes: the same row, the same
 * trigger, the same exclusion constraint, the same refusal. There is no
 * second way into inventory, so a channel and a guest racing for the last
 * night cannot both have it.
 *
 * No channel is connected in this phase, and none is claimed (INV-E). The
 * distribution phase calls this; until then only the integration suite does,
 * racing it against direct holds.
 */
@Injectable()
export class ChannelInventoryEntry {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly claims: LapsedClaims,
  ) {}

  /**
   * Takes every night for the channel's booking, or refuses with
   * `UNIT_UNAVAILABLE`. The same reference delivered again is the same
   * booking: it returns the first allocation and takes nothing more.
   */
  async allocate(
    stay: ChannelStay,
  ): Promise<{ readonly allocationId: string; readonly duplicate: boolean }> {
    return runSerializableWithRetry(
      this.dataSource,
      async (manager) => {
        const allocations = manager.getRepository(InventoryAllocationEntity);
        const range = stayRange(stay.arrival, stay.departure);
        const existing = await allocations.findOne({
          where: { channelReference: stay.channelReference },
        });
        if (existing) {
          if (existing.unitId !== stay.unitId || existing.stay !== range) {
            throw new AppError(
              ErrorCode.CONFLICT,
              'That channel reference already names a different stay.',
            );
          }
          return { allocationId: existing.id, duplicate: true };
        }
        const now = this.clock.now();
        // BOOK-012, BOOK-045: a lapsed hold or request never stands in a channel's way either.
        await this.claims.releaseLapsed(manager, {
          now,
          unitId: stay.unitId,
          stay: { arrival: stay.arrival, departure: stay.departure },
        });
        const id = randomUUID();
        await claimingInventory(() =>
          allocations.insert({
            id,
            unitId: stay.unitId,
            stay: range,
            // Replaced by the database from the unit's capacity.
            exclusive: false,
            status: 'booked',
            holdId: null,
            bookingId: null,
            channelReference: stay.channelReference,
            createdAt: now,
            releasedAt: null,
          }),
        );
        return { allocationId: id, duplicate: false };
      },
      { maxAttempts: STAY_RETRY_ATTEMPTS, refusal: unitUnavailable },
    );
  }

  /** The channel cancelled: its nights go back. False if there was nothing left to give. */
  async release(channelReference: string): Promise<boolean> {
    return runSerializableWithRetry(
      this.dataSource,
      async (manager) => {
        const result = await manager
          .getRepository(InventoryAllocationEntity)
          .update(
            { channelReference, status: Not('released') },
            { status: 'released', releasedAt: this.clock.now() },
          );
        return (result.affected ?? 0) > 0;
      },
      { maxAttempts: STAY_RETRY_ATTEMPTS },
    );
  }
}
