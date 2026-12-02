import { Injectable } from '@nestjs/common';
import type { UserSubject } from '@/modules/authorization/public';
import type { RequestOrigin } from '../shared/request-origin';
import { AccountStatusChanger, type AccountStatusChange } from './account-status-changer';

/** `POST /admin/users/{userId}/reinstatements`. ACC-009. */
@Injectable()
export class ReinstateAccountUseCase {
  constructor(private readonly changer: AccountStatusChanger) {}

  execute(
    subject: UserSubject,
    userId: string,
    reason: string,
    origin: RequestOrigin,
  ): Promise<AccountStatusChange> {
    return this.changer.apply(subject, userId, 'reinstate', reason, origin);
  }
}
