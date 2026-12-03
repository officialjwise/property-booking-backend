import { randomUUID } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ListingStatus, ListingWithdrawalCause } from '@officialjwise/property-booking-contracts';
import { In, Not, type EntityManager } from 'typeorm';
import { OrganizationScope } from '@/modules/authorization/public';
import {
  PropertyChangeHooks,
  type PropertyChange,
  type PropertyEntity,
  type UnitArchived,
  type UnitUpdated,
} from '@/modules/properties/public';
import type { ListingEntity } from '../infrastructure/listing.entities';
import { ListingTables } from '../infrastructure/listing-tables';
import { ListingLifecycle } from './listing-support';

const SETTLED: readonly ListingStatus[] = [ListingStatus.Archived, ListingStatus.LetOrSold];
const LIVE: readonly ListingStatus[] = [ListingStatus.Published, ListingStatus.Paused];

/** The address a revision records as having been there before. Precise: revisions are never public. */
function addressOf(property: Readonly<PropertyEntity>): Record<string, unknown> {
  return {
    houseNumber: property.houseNumber,
    streetLine: property.streetLine,
    streetLine2: property.streetLine2,
    locality: property.locality,
    administrativeArea: property.administrativeArea,
    postalCode: property.postalCode,
    country: property.country,
    nationalAddressCode: property.nationalAddressCode,
    latitude: property.latitude,
    longitude: property.longitude,
  };
}

/**
 * What listings do when their property or unit changes, inside the
 * changing transaction (PROP-009, PROP-014, PROP-015):
 *
 * - an address or location change writes every published listing on the
 *   property a material revision and returns it to review before the new
 *   address is public, whichever organization lists it;
 * - an archived property or unit takes whatever it carried out of
 *   publication, with the reason recorded and the organization told.
 */
@Injectable()
export class ListingPropertyReactions implements OnModuleInit {
  constructor(
    private readonly hooks: PropertyChangeHooks,
    private readonly lifecycle: ListingLifecycle,
  ) {}

  onModuleInit(): void {
    this.hooks.onPropertyChange((manager, change) => this.propertyChanged(manager, change));
    this.hooks.onUnitArchived((manager, change) => this.unitArchived(manager, change));
    this.hooks.onUnitUpdated((manager, change) => this.unitUpdated(manager, change));
  }

  /** A published listing on the unit shows its facts: whatever copies it reads them again. */
  private async unitUpdated(manager: EntityManager, change: UnitUpdated): Promise<void> {
    const listings = await this.listingsWhere(manager, { unitId: change.unit.id });
    for (const listing of listings.filter((each) => each.status === ListingStatus.Published)) {
      await this.lifecycle.announceRevised(manager, listing, ['unit']);
    }
  }

  private listingsWhere(
    manager: EntityManager,
    where: { propertyId?: string; unitId?: string },
  ): Promise<ListingEntity[]> {
    // Every organization's listings: the owner's, and any mandate holder's.
    return ListingTables.listings.find(manager, OrganizationScope.forSystem('event-reaction'), {
      where: { ...where, status: Not(In(SETTLED)) },
      order: { id: 'ASC' },
      lock: 'pessimistic_write',
    });
  }

  private async propertyChanged(manager: EntityManager, change: PropertyChange): Promise<void> {
    if (change.kind === 'archived') {
      for (const listing of await this.listingsWhere(manager, { propertyId: change.after.id })) {
        if (LIVE.includes(listing.status)) {
          await this.lifecycle.withdraw(manager, listing, {
            cause: ListingWithdrawalCause.PropertyArchived,
            reason: 'The property was archived.',
            actorId: change.actorId,
            sourceEventId: randomUUID(),
          });
        }
      }
      return;
    }
    if (!change.changed.includes('address') && !change.changed.includes('coordinates')) {
      return;
    }
    for (const listing of await this.listingsWhere(manager, { propertyId: change.after.id })) {
      const version = listing.contentVersion + 1;
      const scope = OrganizationScope.forSystem('event-reaction', [listing.organizationId]);
      const reviewed = this.lifecycle.reviewRequired(listing.intent);
      const next = { ...listing, contentVersion: version };
      if (listing.status === ListingStatus.Published) {
        await ListingTables.listings.update(
          manager,
          scope,
          { id: listing.id },
          { contentVersion: version, status: ListingStatus.InReview, updatedAt: change.at },
        );
        await this.lifecycle.revise(manager, next, {
          changed: ['address'],
          material: true,
          previous: addressOf(change.before),
          actorId: change.actorId,
        });
        await this.lifecycle.requestReview(manager, next, change.actorId);
        await this.lifecycle.unpublished(manager, listing, ListingStatus.InReview, change.at);
        continue;
      }
      const toReview = reviewed && listing.status === ListingStatus.Submitted;
      await ListingTables.listings.update(
        manager,
        scope,
        { id: listing.id },
        {
          contentVersion: version,
          updatedAt: change.at,
          ...(toReview ? { status: ListingStatus.InReview } : {}),
        },
      );
      if (toReview || (reviewed && listing.status === ListingStatus.InReview)) {
        await this.lifecycle.requestReview(manager, next, change.actorId);
      }
    }
  }

  private async unitArchived(manager: EntityManager, change: UnitArchived): Promise<void> {
    for (const listing of await this.listingsWhere(manager, { unitId: change.unit.id })) {
      if (LIVE.includes(listing.status)) {
        await this.lifecycle.withdraw(manager, listing, {
          cause: ListingWithdrawalCause.PropertyArchived,
          reason: 'The unit was archived.',
          actorId: change.actorId,
          sourceEventId: randomUUID(),
        });
      }
    }
  }
}
