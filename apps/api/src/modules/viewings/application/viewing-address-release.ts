import { Injectable, type OnModuleInit } from '@nestjs/common';
import { AddressReleaseGround } from '@officialjwise/property-booking-contracts';
import { In } from 'typeorm';
import { AddressReleaseGrounds } from '@/modules/listings/public';
import { ADDRESS_RELEASING_STATUSES } from '../domain/viewing-lifecycle';
import { ViewingTables } from '../infrastructure/viewing-tables';
import { participantScope } from './viewing-support';

/**
 * PROP-037: an accepted viewing is a ground for releasing a listing's
 * precise address to the person who is to view it. Accepted means confirmed
 * by both sides and not cancelled; a completed viewing keeps the ground.
 */
@Injectable()
export class ViewingAddressRelease implements OnModuleInit {
  constructor(private readonly grounds: AddressReleaseGrounds) {}

  onModuleInit(): void {
    this.grounds.provide(async (manager, { listingId, userId }) => {
      const [viewing] = await ViewingTables.viewings.find(manager, participantScope(), {
        where: {
          listingId,
          seekerUserId: userId,
          status: In([...ADDRESS_RELEASING_STATUSES]),
        },
        order: { startsAt: 'DESC', id: 'DESC' },
        take: 1,
      });
      return viewing ? { type: AddressReleaseGround.AcceptedViewing, id: viewing.id } : null;
    });
  }
}
