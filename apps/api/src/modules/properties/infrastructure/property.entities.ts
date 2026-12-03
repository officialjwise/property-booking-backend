import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * A property's identity and ownership, and nothing else: what a mandate and a
 * property authority verification need to hang on. Phase 3 owns the rest of
 * the property model and extends this table with ALTER TABLE.
 */
@Entity({ name: 'properties' })
export class PropertyEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  /** The owning organization. */
  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** Registered with the data source by name, never by glob. */
export const PROPERTIES_ENTITIES = [PropertyEntity] as const;
