import {
  asIsoDateTime,
  type IsoDateTime,
  type ListingReviewQueueItem,
  type ListingRevisionView,
  type ListingView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import type { ListingRecord } from '../application/listing.use-cases';
import type { ReviewRecord } from '../application/review.use-cases';
import { priceOf } from '../application/listing-support';
import type { ListingRevisionEntity } from '../infrastructure/listing.entities';

const uuid = (value: string): Uuid => value as Uuid;
const instant = (value: Date | null): IsoDateTime | null => (value ? asIsoDateTime(value) : null);

/** The publishing organization's view of its listing: an explicit allowlist. */
export function presentListing(record: ListingRecord): ListingView {
  const { listing, review } = record;
  return {
    id: uuid(listing.id),
    organizationId: uuid(listing.organizationId),
    propertyId: uuid(listing.propertyId),
    propertyType: record.propertyType,
    unitId: listing.unitId ? uuid(listing.unitId) : null,
    intent: listing.intent,
    status: listing.status,
    title: listing.title,
    description: listing.description,
    price: priceOf(listing),
    addressDisplayPolicy: listing.addressDisplayPolicy,
    contentVersion: listing.contentVersion,
    createdAt: asIsoDateTime(listing.createdAt),
    updatedAt: asIsoDateTime(listing.updatedAt),
    submittedAt: instant(listing.submittedAt),
    publishedAt: instant(listing.publishedAt),
    expiresAt: instant(listing.expiresAt),
    pausedAt: instant(listing.pausedAt),
    expiredAt: instant(listing.expiredAt),
    withdrawal:
      listing.withdrawalCause && listing.withdrawalReason && listing.withdrawnAt
        ? {
            cause: listing.withdrawalCause,
            reason: listing.withdrawalReason,
            at: asIsoDateTime(listing.withdrawnAt),
          }
        : null,
    completedAt: instant(listing.completedAt),
    archivedAt: instant(listing.archivedAt),
    review: review
      ? {
          status: review.status,
          reason: review.reason,
          requestedAt: asIsoDateTime(review.requestedAt),
          decidedAt: instant(review.decidedAt),
        }
      : null,
  };
}

export function presentRevision(revision: ListingRevisionEntity): ListingRevisionView {
  return {
    id: uuid(revision.id),
    listingId: uuid(revision.listingId),
    actorId: revision.actorId ? uuid(revision.actorId) : null,
    changedAt: asIsoDateTime(revision.changedAt),
    changed: revision.changed,
    material: revision.material,
    previous: revision.previous,
  };
}

/**
 * What a moderator sees of a listing under review: its content, and the area
 * it is in. Never its street, its coordinates or a title reference, whatever
 * its display policy (SRS 3.1, INV-D7).
 */
export function presentReviewItem(record: ReviewRecord): ListingReviewQueueItem {
  const { review, listing, property } = record;
  return {
    reviewId: uuid(review.id),
    listingId: uuid(listing.id),
    organizationId: uuid(listing.organizationId),
    contentVersion: review.contentVersion,
    status: review.status,
    requestedAt: asIsoDateTime(review.requestedAt),
    claimedBy: review.claimedBy ? uuid(review.claimedBy) : null,
    claimedUntil: instant(review.claimedUntil),
    listing: {
      intent: listing.intent,
      title: listing.title,
      description: listing.description,
      price: priceOf(listing),
      propertyType: property?.type ?? null,
      locality: property?.locality ?? null,
      administrativeArea: property?.administrativeArea ?? null,
      country: property?.country ?? null,
    },
  };
}
