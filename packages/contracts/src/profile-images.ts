import type { IsoDateTime } from './common/branded';
import type { ImageContentType } from './media';

/**
 * Profile photos and organization logos.
 *
 * A person has at most one profile photo and an organization at most one
 * logo; uploading again replaces it. Each upload is checked by its content
 * (JPEG or PNG only, whatever it is called), has its location and device
 * metadata stripped, and is malware-scanned before it is ever served. A file
 * the scan could not clear is kept `quarantined` and served to nobody.
 *
 * Who sees a profile photo: the person themselves; members of an
 * organization they belong to; platform support staff; and, because agents
 * meet the public, anyone at all when the person is an agent. Everyone else
 * gets `404`. An organization's logo is public while the organization is
 * active; before that, only its members and platform staff see it. Every
 * path is relative to `/api/v1`.
 */

export const ProfileImageStatus = {
  /** Scanned clean and served. */
  Approved: 'approved',
  /** The scan could not clear it (no scanner available): served to nobody. */
  Quarantined: 'quarantined',
} as const;
export type ProfileImageStatus = (typeof ProfileImageStatus)[keyof typeof ProfileImageStatus];

/**
 * `PUT /me/photo`, `GET /me/photo`, `PUT /organizations/{organizationId}/logo`.
 * Upload as `multipart/form-data` with one field, `file`.
 */
export interface ProfileImageView {
  readonly status: ProfileImageStatus;
  readonly contentType: ImageContentType;
  readonly byteSize: number;
  readonly uploadedAt: IsoDateTime;
  /** Where the image is served, relative to `/api/v1`; null while quarantined. */
  readonly url: string | null;
}
