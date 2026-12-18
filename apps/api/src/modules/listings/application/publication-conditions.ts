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
/** Which of `listingIds` are in standing for their listing fee at `at` (FEE-010, INV-D8). */
export type FeeStandingCheck = (
  manager: EntityManager,
  listingIds: readonly string[],
  at: Date,
) => Promise<ReadonlySet<string>>;

/**
 * Publish-gate conditions that other modules answer, registered rather than
 * imported, so listings depends on none of them. Every one fails closed: with
 * nothing registered, the condition is unmet.
 *
 * - Approved media (condition 6): the media module.
 * - Short-stay bookability, an active rate plan and bookable availability
 *   (PROP-018): phase 6. Until it registers, no short stay publishes, which
 *   the phase 3 prompt names as correct.
 * - Fee standing (FEE-010, INV-D8): the fees module. Nothing owed, or a paid
 *   period covering the present, or, for a listing already published when
 *   the first fee took effect, that fee's first period. Asked by the gate and
 *   by every public read; with nothing registered, no listing is in standing.
 */
@Injectable()
export class ListingConditionProviders {
  private mediaCounter: ApprovedMediaCounter | null = null;
  private shortStay: ShortStayBookability | null = null;
  private feeStanding: FeeStandingCheck | null = null;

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

  provideFeeStanding(check: FeeStandingCheck): void {
    if (this.feeStanding) {
      throw new Error('Fee standing is already answered by another provider');
    }
    this.feeStanding = check;
  }

  inFeeStanding(
    manager: EntityManager,
    listingIds: readonly string[],
    at: Date,
  ): Promise<ReadonlySet<string>> {
    if (listingIds.length === 0) return Promise.resolve(new Set());
    return this.feeStanding
      ? this.feeStanding(manager, listingIds, at)
      : Promise.resolve(new Set());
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

  private coverPhotosOf: CoverPhotoSource | null = null;

  /** The photograph a page of listings shows each by; the media module answers. */
  provideCoverPhotos(source: CoverPhotoSource): void {
    if (this.coverPhotosOf) {
      throw new Error('Cover photographs are already provided by another module');
    }
    this.coverPhotosOf = source;
  }

  coverPhotos(
    manager: EntityManager,
    listingIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    return this.coverPhotosOf && listingIds.length > 0
      ? this.coverPhotosOf(manager, listingIds)
      : Promise.resolve(new Map());
  }
}

export type PublicMediaSource = (
  manager: EntityManager,
  listingId: string,
) => Promise<readonly PublicMediaItem[]>;

/** The path of each listing's first public photograph, by listing id; none, and it is absent. */
export type CoverPhotoSource = (
  manager: EntityManager,
  listingIds: readonly string[],
) => Promise<ReadonlyMap<string, string>>;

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
