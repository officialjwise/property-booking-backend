import type {
  ConsentCaptureMechanism,
  ConsentDecision,
  LawfulBasis,
  RecordedConsentPurpose,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

/**
 * One consent decision. Append-only: the database refuses UPDATE and DELETE,
 * so a withdrawal is always a new row beside the grant it withdraws. ACC-034.
 */
@Entity({ name: 'consent_records' })
export class ConsentRecordEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  purpose!: RecordedConsentPurpose;

  @Column({ type: 'text' })
  decision!: ConsentDecision;

  @Column({ name: 'lawful_basis', type: 'text' })
  lawfulBasis!: LawfulBasis;

  @Column({ name: 'notice_version', type: 'text' })
  noticeVersion!: string;

  @Column({ name: 'capture_mechanism', type: 'text' })
  captureMechanism!: ConsentCaptureMechanism;

  @Column({ name: 'recorded_at', type: 'timestamptz' })
  recordedAt!: Date;

  @Column({ name: 'correlation_id', type: 'text' })
  correlationId!: string;

  /** Insertion order, assigned by the database. The driver returns bigint as a string. */
  @Column({
    type: 'bigint',
    generated: 'identity',
    generatedIdentity: 'ALWAYS',
    insert: false,
    update: false,
  })
  sequence!: string;
}
