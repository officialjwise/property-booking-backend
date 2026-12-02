import { Column, Entity, PrimaryColumn } from 'typeorm';

/** The password hash, one per person. Deleted outright when the account closes. */
@Entity({ name: 'user_credentials' })
export class UserCredentialEntity {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** A PHC string: `$argon2id$...` or `$scrypt$...`. Never logged, never serialised. */
  @Column({ name: 'password_hash', type: 'text' })
  passwordHash!: string;

  @Column({ name: 'password_changed_at', type: 'timestamptz' })
  passwordChangedAt!: Date;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
