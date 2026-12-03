import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type {
  AddressReleaseGround,
  PublicMediaItem,
} from '@officialjwise/property-booking-contracts';
import type { ListingEntity } from '../infrastructure/listing.entities';

export type ApprovedMediaCounter = (manager: EntityManager, listingId: string) => Promise<number>;
export type ShortStayBookability = (
  manager: EntityManager,
  listing: Readonly<ListingEntity>,
) => Promise<boolean>;

/**
 * Publish-gate conditions that other modules answer, registered rather than
 * imported, so listings depends on none of them. Every one fails closed: with
 * nothing registered, the condition is unmet.
 *
 * - Approved media (condition 6): the media module.
 * - Short-stay bookability, an active rate plan and bookable availability
 *   (PROP-018): phase 6. Until it registers, no short stay publishes, which
 *   the phase 3 prompt names as correct.
 */
@Injectable()
export class ListingConditionProviders {
  private mediaCounter: ApprovedMediaCounter | null = null;
  private shortStay: ShortStayBookability | null = null;

  provideApprovedMediaCount(counter: ApprovedMediaCounter): void {
    if (this.mediaCounter) {
      throw new Error('Approved media are already counted by another provider');
    }
    this.mediaCounter = counter;
  }

  provideShortStayBookability(check: ShortStayBookability): void {
    if (this.shortStay) {
      throw new Error('Short-stay bookability is already answered by another provider');
    }
    this.shortStay = check;
  }

  approvedMediaCount(manager: EntityManager, listingId: string): Promise<number> {
    return this.mediaCounter ? this.mediaCounter(manager, listingId) : Promise.resolve(0);
  }

  shortStayBookable(manager: EntityManager, listing: Readonly<ListingEntity>): Promise<boolean> {
    return this.shortStay ? this.shortStay(manager, listing) : Promise.resolve(false);
  }

  private publicMediaOf: PublicMediaSource | null = null;

  /** What a public read shows of a listing's media; the media module answers. */
  providePublicMedia(source: PublicMediaSource): void {
    if (this.publicMediaOf) {
      throw new Error('Public media are already provided by another module');
    }
    this.publicMediaOf = source;
  }

  publicMedia(manager: EntityManager, listingId: string): Promise<readonly PublicMediaItem[]> {
    return this.publicMediaOf ? this.publicMediaOf(manager, listingId) : Promise.resolve([]);
  }
}

export type PublicMediaSource = (
  manager: EntityManager,
  listingId: string,
) => Promise<readonly PublicMediaItem[]>;

/** Why a person may have a listing's precise address, or null if they may not. */
export type AddressReleaseCheck = (
  manager: EntityManager,
  request: { readonly listingId: string; readonly userId: string },
) => Promise<{ readonly type: AddressReleaseGround; readonly id: string } | null>;

/**
 * PROP-037: the grounds on which a precise address is released. Viewings
 * (phase 5) and bookings (phase 6) register theirs; until then there are
 * none, and every release is refused. Fails closed.
 */
@Injectable()
export class AddressReleaseGrounds {
  private readonly checks: AddressReleaseCheck[] = [];

  provide(check: AddressReleaseCheck): void {
    this.checks.push(check);
  }

  async groundFor(
    manager: EntityManager,
    request: { readonly listingId: string; readonly userId: string },
  ): Promise<{ readonly type: AddressReleaseGround; readonly id: string } | null> {
    for (const check of this.checks) {
      const ground = await check(manager, request);
      if (ground) {
        return ground;
      }
    }
    return null;
  }
}
