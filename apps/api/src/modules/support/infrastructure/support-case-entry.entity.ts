import type {
  SupportCaseEntryKind,
  SupportCaseEvent,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/** One thing in a case's history. Never edited or removed: the database refuses both. */
@Entity({ name: 'support_case_entries' })
export class SupportCaseEntryEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'case_id', type: 'uuid' })
  caseId!: string;

  @Column({ name: 'author_id', type: 'uuid' })
  authorId!: string;

  @Column({ name: 'from_staff', type: 'boolean' })
  fromStaff!: boolean;

  @Column({ type: 'text' })
  kind!: SupportCaseEntryKind;

  @Column({ type: 'text', nullable: true })
  body!: string | null;

  @Column({ type: 'text', nullable: true })
  event!: SupportCaseEvent | null;

  @Column({ type: 'jsonb' })
  details!: Record<string, string>;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
