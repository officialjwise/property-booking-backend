import {
  asIsoDateTime,
  type IsoDateTime,
  type MediaView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import type { MediaRecord } from '../application/media.use-cases';

const uuid = (value: string): Uuid => value as Uuid;
const instant = (value: Date | null): IsoDateTime | null => (value ? asIsoDateTime(value) : null);

/** The organization's view of a media item. Never a storage key, never the original. */
export function presentMedia(record: MediaRecord): MediaView {
  const { media } = record;
  return {
    id: uuid(media.id),
    listingId: uuid(media.listingId),
    kind: media.kind,
    status: media.status,
    contentType: media.contentType,
    byteSize: media.byteSize,
    caption: media.caption,
    linkUrl: media.linkUrl,
    linkProvider: media.linkProvider,
    rejection: media.rejectionReason,
    rightsConfirmedAt: asIsoDateTime(media.rightsConfirmedAt),
    createdAt: asIsoDateTime(media.createdAt),
    approvedAt: instant(media.approvedAt),
    removedAt: instant(media.removedAt),
    variants: record.variants.map((variant) => variant.name),
  };
}
