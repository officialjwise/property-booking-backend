import type {
  ImageContentType,
  ProfileImageStatus,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/** A person's one profile photo. Deleted when removed or when the account closes. */
@Entity({ name: 'user_photos' })
export class UserPhotoEntity {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  status!: ProfileImageStatus;

  @Column({ name: 'content_type', type: 'text' })
  contentType!: ImageContentType;

  @Column({ name: 'byte_size', type: 'integer' })
  byteSize!: number;

  /** The stripped, scanned file. Never served unless approved. */
  @Column({ name: 'storage_key', type: 'text' })
  storageKey!: string;

  @Column({ name: 'uploaded_at', type: 'timestamptz' })
  uploadedAt!: Date;

  @Column({ name: 'scanned_at', type: 'timestamptz', nullable: true })
  scannedAt!: Date | null;
}
