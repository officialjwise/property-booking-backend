import type {
  SettingChangeState,
  SettingKey,
  SettingValue,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * One change to a setting (ADM-029). Read through this entity; written by
 * SQL, because a JSON `null` (no limit) and an SQL `NULL` (the environment's
 * value) are different answers and TypeORM writes both as the second.
 */
@Entity({ name: 'setting_changes' })
export class SettingChangeEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'setting_key', type: 'text' })
  settingKey!: SettingKey;

  @Column({ type: 'jsonb', nullable: true })
  value!: SettingValue;

  @Column({ name: 'follows_environment', type: 'boolean' })
  followsEnvironment!: boolean;

  @Column({ name: 'restores_change_id', type: 'uuid', nullable: true })
  restoresChangeId!: string | null;

  @Column({ type: 'text' })
  reason!: string;

  @Column({ name: 'requested_by', type: 'uuid' })
  requestedBy!: string;

  @Column({ name: 'requested_at', type: 'timestamptz' })
  requestedAt!: Date;

  @Column({ name: 'second_person_required', type: 'boolean' })
  secondPersonRequired!: boolean;

  @Column({ type: 'text' })
  state!: SettingChangeState;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ name: 'decision_reason', type: 'text', nullable: true })
  decisionReason!: string | null;

  @Column({ type: 'integer', nullable: true })
  version!: number | null;
}
