import { Injectable } from '@nestjs/common';
import type { UserSubject } from '@/modules/authorization/public';
import type { RequestOrigin } from '../shared/request-origin';
import { AccountStatusChanger, type AccountStatusChange } from './account-status-changer';

/** `POST /admin/users/{userId}/suspensions`. ACC-038. */
@Injectable()
export class SuspendAccountUseCase {
  constructor(private readonly changer: AccountStatusChanger) {}

  execute(
    subject: UserSubject,
    userId: string,
    reason: string,
    origin: RequestOrigin,
  ): Promise<AccountStatusChange> {
    return this.changer.apply(subject, userId, 'suspend', reason, origin);
  }
}
