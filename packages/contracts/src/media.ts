import type { IsoDateTime, Uuid } from './common/branded';
import type { MediaStatus } from './enums';

/**
 * A listing's media. PROP-025 to PROP-033.
 *
 * A photo arrives in two steps: the API first issues an upload intent for a
 * listing, recording what is coming and that the uploader holds the right to
 * publish it; the file then goes to the intent's single-use URL. Its content
 * is checked by what it is, not what it is called, its location and device
 * metadata are stripped, and it is quarantined until a malware scan passes.
 * Only derived variants are ever served; the original upload never is. Video
 * and tour links are accepted from an allowlist of providers only. Every
 * path is relative to `/api/v1`.
 */

export const MediaKind = {
  Image: 'image',
  VideoLink: 'video_link',
  TourLink: 'tour_link',
} as const;
export type MediaKind = (typeof MediaKind)[keyof typeof MediaKind];

/** The photo formats accepted, checked against the bytes themselves. */
export const ImageContentType = {
  Jpeg: 'image/jpeg',
  Png: 'image/png',
} as const;
export type ImageContentType = (typeof ImageContentType)[keyof typeof ImageContentType];

/**
 * Why an upload was refused or a photo rejected (PROP-033). Each is the
 * `rule` of the `MEDIA_REJECTED` error's detail, and the media's
 * `rejection` once it has one.
 */
export const MediaRejection = {
  /** The bytes are not a well-formed image of their kind. */
  Corrupted: 'corrupted',
  /** The bytes are not a JPEG or PNG at all. */
  UnsupportedContent: 'unsupported_content',
  /** The bytes are a different format from the one declared. */
  ContentTypeMismatch: 'content_type_mismatch',
  /** The malware scan found something. */
  Infected: 'infected',
  /** The upload arrived after its intent lapsed. */
  UploadExpired: 'upload_expired',
} as const;
export type MediaRejection = (typeof MediaRejection)[keyof typeof MediaRejection];

/**
 * `POST /listings/{listingId}/media`. An upload intent for one photo. The
 * uploader confirms holding the right to publish it, and that is recorded
 * with the media (PROP-030).
 */
export interface RequestMediaUploadRequest {
  readonly contentType: ImageContentType;
  /** The file's size in bytes, at most the configured maximum. */
  readonly byteSize: number;
  /** Must be `true`. */
  readonly rightsConfirmed: boolean;
  readonly caption?: string | null;
}

/** Where and until when the file may be sent. */
export interface MediaUploadTarget {
  /** Single use. Send the file as multipart form field `file`, with the same session. */
  readonly url: string;
  readonly method: 'POST';
  readonly field: 'file';
  readonly expiresAt: IsoDateTime;
  readonly maxBytes: number;
}

export interface MediaUploadIntent {
  readonly media: MediaView;
  readonly upload: MediaUploadTarget;
}

/**
 * `POST /listings/{listingId}/media-links`. A video or virtual tour hosted
 * by an allowlisted provider, over HTTPS (PROP-032).
 */
export interface AddMediaLinkRequest {
  readonly kind: typeof MediaKind.VideoLink | typeof MediaKind.TourLink;
  readonly url: string;
  /** Must be `true`. */
  readonly rightsConfirmed: boolean;
  readonly caption?: string | null;
}

/** The publishing organization's view of one media item. */
export interface MediaView {
  readonly id: Uuid;
  readonly listingId: Uuid;
  readonly kind: MediaKind;
  readonly status: MediaStatus;
  readonly contentType: ImageContentType | null;
  readonly byteSize: number | null;
  readonly caption: string | null;
  readonly linkUrl: string | null;
  readonly linkProvider: string | null;
  readonly rejection: MediaRejection | null;
  readonly rightsConfirmedAt: IsoDateTime;
  readonly createdAt: IsoDateTime;
  readonly approvedAt: IsoDateTime | null;
  readonly removedAt: IsoDateTime | null;
  /** Served variants of an approved photo, by name. Never the original. */
  readonly variants: readonly string[];
}

/** What a published listing shows of one media item. */
export interface PublicMediaItem {
  readonly id: Uuid;
  readonly kind: MediaKind;
  readonly caption: string | null;
  /** A served variant for a photo; the provider's URL for a link. */
  readonly url: string;
}
