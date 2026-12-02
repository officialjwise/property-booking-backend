import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { AuditAction, type UpdateProfileRequest } from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { UserEntity } from '../../infrastructure/entities/user.entity';
import { loadAccountView, type AccountView } from './account-view';

/**
 * `PATCH /me`. ACC-008. Only the fields present change, and the audit records
 * which fields changed, never their values.
 */
@Injectable()
export class UpdateProfileUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(subject: UserSubject, changes: UpdateProfileRequest): Promise<AccountView> {
    this.authorization.ensure(subject, Action.ProfileUpdate, { type: 'user', id: subject.userId });

    const patch: Partial<Pick<UserEntity, 'displayName' | 'phone' | 'locale' | 'timeZone'>> = {};
    if (changes.displayName !== undefined) {
      patch.displayName = changes.displayName.trim();
    }
    if (changes.phone !== undefined) {
      patch.phone = changes.phone; // null removes the number
    }
    if (changes.locale !== undefined) {
      patch.locale = changes.locale;
    }
    if (changes.timeZone !== undefined) {
      patch.timeZone = changes.timeZone;
    }
    const fields = Object.keys(patch);

    return this.dataSource.transaction(async (manager) => {
      if (fields.length > 0) {
        await manager
          .getRepository(UserEntity)
          .update({ id: subject.userId }, { ...patch, updatedAt: this.clock.now() });
        await this.audit.record(
          {
            action: AuditAction.UserProfileUpdated,
            actorType: 'user',
            actorId: subject.userId,
            targetType: 'user',
            targetId: subject.userId,
            metadata: { fields },
          },
          manager,
        );
      }
      return loadAccountView(manager, subject.userId);
    });
  }
}
