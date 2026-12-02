import type { PlatformRole } from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/** A staff role held by a person. ADM-001. */
@Entity({ name: 'user_platform_roles' })
export class UserPlatformRoleEntity {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @PrimaryColumn({ type: 'text' })
  role!: PlatformRole;

  @Column({ name: 'granted_at', type: 'timestamptz' })
  grantedAt!: Date;

  /** Null only for roles granted by a bootstrap script rather than a person. */
  @Column({ name: 'granted_by', type: 'uuid', nullable: true })
  grantedBy!: string | null;
}
