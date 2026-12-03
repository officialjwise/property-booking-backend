import type { IsoDateTime, Uuid } from './common/branded';
import type { ImageContentType } from './media';

/**
 * Photos of a property and of each of its units: a private gallery.
 *
 * Seen only by the organization's members and platform support staff:
 * photos can show a house number or a street, which a listing's address
 * policy may deliberately hide. A listing shows a gallery photo publicly only
 * when its organization picks it, with `POST /listings/{listingId}/gallery-photos`.
 *
 * Every photo is checked by its content (JPEG or PNG only), stripped of
 * location and device metadata, and malware-scanned before it is stored. An
 * infected file is refused; a file no scanner could clear is kept
 * `quarantined` and served to nobody. Every path is relative to `/api/v1`.
 */

/** The most live photos a property's own gallery, or a unit's, may hold. */
export const PROPERTY_GALLERY_MAX_IMAGES = 50;

/** The most media items (photos, video and tour links) a listing may hold. */
export const LISTING_MAX_MEDIA = 50;

export const PropertyImageStatus = {
  Approved: 'approved',
  /** No scanner could clear it: served to nobody. */
  Quarantined: 'quarantined',
  /** Removed from the gallery; its file is deleted. */
  Removed: 'removed',
} as const;
export type PropertyImageStatus = (typeof PropertyImageStatus)[keyof typeof PropertyImageStatus];

/**
 * `POST /properties/{propertyId}/images`, `POST /units/{unitId}/images`:
 * multipart with `file` (a JPEG or PNG) and an optional `caption`.
 */
export interface PropertyImageView {
  readonly id: Uuid;
  readonly propertyId: Uuid;
  /** Null for a photo of the property as a whole. */
  readonly unitId: Uuid | null;
  readonly status: PropertyImageStatus;
  readonly contentType: ImageContentType;
  readonly byteSize: number;
  readonly caption: string | null;
  readonly uploadedAt: IsoDateTime;
  readonly removedAt: IsoDateTime | null;
  /** Where the image is served, relative to `/api/v1`; null unless approved. */
  readonly url: string | null;
}

/**
 * `POST /listings/{listingId}/gallery-photos`. Copies an approved photo from
 * the listing's own property or unit gallery into the listing, as an approved
 * photo. The listing's copy is independent: removing the gallery photo later
 * leaves it.
 */
export interface AddGalleryPhotoRequest {
  readonly propertyImageId: Uuid;
  readonly caption?: string | null;
}
