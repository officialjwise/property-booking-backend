import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { loadAccountView, type AccountView } from './account-view';

/** `GET /me`. */
@Injectable()
export class GetCurrentUserUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject): Promise<AccountView> {
    this.authorization.ensure(subject, Action.ProfileRead, { type: 'user', id: subject.userId });
    return loadAccountView(this.dataSource.manager, subject.userId);
  }
}
