import type {
  AssuranceLevel,
  AuthenticationMethod,
  SessionRevocationReason,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

export type SessionStatus = 'active' | 'revoked';

/** One sign-in, and its refresh-token family. */
@Entity({ name: 'sessions' })
export class SessionEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  status!: SessionStatus;

  @Column({ name: 'assurance_level', type: 'text' })
  assuranceLevel!: AssuranceLevel;

  @Column({ name: 'authentication_methods', type: 'text', array: true })
  authenticationMethods!: AuthenticationMethod[];

  @Column({ name: 'authenticated_at', type: 'timestamptz' })
  authenticatedAt!: Date;

  @Column({ name: 'step_up_at', type: 'timestamptz', nullable: true })
  stepUpAt!: Date | null;

  /** The generation of the only refresh token that is currently valid. */
  @Column({ name: 'refresh_generation', type: 'int' })
  refreshGeneration!: number;

  @Column({ name: 'last_refreshed_at', type: 'timestamptz', nullable: true })
  lastRefreshedAt!: Date | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  /** Absolute. Rotation never extends it. */
  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;

  @Column({ name: 'revocation_reason', type: 'text', nullable: true })
  revocationReason!: SessionRevocationReason | null;

  @Column({ name: 'user_agent', type: 'text', nullable: true })
  userAgent!: string | null;

  @Column({ name: 'source_address', type: 'inet', nullable: true })
  sourceAddress!: string | null;
}
