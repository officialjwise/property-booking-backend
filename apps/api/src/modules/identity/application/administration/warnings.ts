import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  UserStatus,
  type AccountWarningsQuery,
  type CursorPage,
  type CursorPageQuery,
  type ReportReason,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { conflict, notFound } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { AccountWarningEntity } from '../../infrastructure/entities/account-warning.entity';
import { SecurityNotice } from '../notifications/identity-events';
import { lockAccountForChange } from '../shared/account-locks';
import { platformRolesOf } from '../shared/current-standing';
import type { RequestOrigin } from '../shared/request-origin';
import { StaffActions } from './staff-actions';

export interface WarningInput {
  readonly reasonCode: ReportReason;
  readonly reason: string;
}

/**
 * `POST /admin/users/{userId}/warnings`. ADM-019, ADM-022.
 *
 * The lightest enforcement action: a warning in the account's record, with a
 * reason code, and nothing restricted. Whoever may restrict the account gives
 * it: an administrator or support agent, and for a staff account an
 * administrator only. The owner is told, in the app and by email, the reason's
 * category and how to appeal, which is a support case about the warning.
 */
@Injectable()
export class WarnAccountUseCase {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly staff: StaffActions,
    private readonly authorization: AuthorizationService,
  ) {}

  execute(
    subject: UserSubject,
    userId: string,
    input: WarningInput,
    origin: RequestOrigin,
  ): Promise<AccountWarningEntity> {
    return this.staff.run(subject, async (manager, actor) => {
      this.authorization.ensure(actor, Action.UserWarn, {
        type: 'managed_account',
        id: userId,
        platformRoles: await platformRolesOf(manager, userId),
      });
      const user = await lockAccountForChange(manager, userId);
      if (!user) {
        throw notFound('Account');
      }
      if (user.status === UserStatus.Closed) {
        throw conflict('A closed account cannot be warned.');
      }
      const warning: AccountWarningEntity = {
        id: randomUUID(),
        userId,
        reasonCode: input.reasonCode,
        reason: input.reason,
        issuedBy: actor.userId,
        issuedAt: this.clock.now(),
        withdrawnBy: null,
        withdrawnAt: null,
        withdrawalReason: null,
      };
      await manager.getRepository(AccountWarningEntity).insert(warning);
      await this.staff.record(manager, {
        actor,
        action: AuditAction.UserWarned,
        targetUserId: userId,
        notice: SecurityNotice.AccountWarned,
        noticeDetails: { warningId: warning.id, reasonCode: warning.reasonCode },
        origin,
        reason: input.reason,
        metadata: { warningId: warning.id, reasonCode: warning.reasonCode },
      });
      return warning;
    });
  }
}

/**
 * `POST /admin/warnings/{warningId}/withdrawals`. ADM-023.
 *
 * A warning given wrongly, or upheld on appeal against, is withdrawn: it
 * stays in the record, marked withdrawn, with who withdrew it and why. Anyone
 * who could have given it may withdraw it, the one who gave it included. The
 * owner is told.
 */
@Injectable()
export class WithdrawWarningUseCase {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly staff: StaffActions,
    private readonly authorization: AuthorizationService,
  ) {}

  execute(
    subject: UserSubject,
    warningId: string,
    reason: string,
    origin: RequestOrigin,
  ): Promise<AccountWarningEntity> {
    return this.staff.run(subject, async (manager, actor) => {
      const warnings = manager.getRepository(AccountWarningEntity);
      const found = await warnings.findOneBy({ id: warningId });
      if (!found) {
        throw notFound('Warning');
      }
      this.authorization.ensure(actor, Action.WarningWithdraw, {
        type: 'managed_account',
        id: found.userId,
        platformRoles: await platformRolesOf(manager, found.userId),
      });
      await lockAccountForChange(manager, found.userId);
      const warning = (await warnings.findOne({
        where: { id: warningId },
        lock: { mode: 'pessimistic_write' },
      }))!;
      if (warning.withdrawnAt !== null) {
        throw conflict('This warning has already been withdrawn.');
      }
      const withdrawal: Partial<AccountWarningEntity> = {
        withdrawnBy: actor.userId,
        withdrawnAt: this.clock.now(),
        withdrawalReason: reason,
      };
      await warnings.update({ id: warning.id }, withdrawal);
      await this.staff.record(manager, {
        actor,
        action: AuditAction.UserWarningWithdrawn,
        targetUserId: warning.userId,
        notice: SecurityNotice.WarningWithdrawn,
        noticeDetails: { warningId: warning.id },
        origin,
        reason,
        metadata: { warningId: warning.id, issuedBy: warning.issuedBy },
      });
      return { ...warning, ...withdrawal };
    });
  }
}

/** `GET /admin/warnings`. ADM-019. Every warning, newest first, to the staff who may give one. */
@Injectable()
export class ListWarningsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    query: AccountWarningsQuery,
  ): Promise<CursorPage<AccountWarningEntity>> {
    this.authorization.ensure(subject, Action.WarningRead, { type: 'platform_setting' });
    const builder = this.dataSource
      .getRepository(AccountWarningEntity)
      .createQueryBuilder('warning');
    if (query.userId) {
      builder.andWhere('warning.userId = :userId', { userId: query.userId });
    }
    if (query.withdrawn !== undefined) {
      builder.andWhere(
        query.withdrawn ? 'warning.withdrawnAt IS NOT NULL' : 'warning.withdrawnAt IS NULL',
      );
    }
    const rows = await keysetPage(builder, 'warning', 'issuedAt', query).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.issuedAt, id: row.id }),
      (row) => row,
    );
  }
}

/** `GET /me/warnings`. ADM-022. The person's own warnings, newest first, withdrawn ones included. */
@Injectable()
export class ListMyWarningsUseCase {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async execute(
    subject: UserSubject,
    query: CursorPageQuery,
  ): Promise<CursorPage<AccountWarningEntity>> {
    const builder = this.dataSource
      .getRepository(AccountWarningEntity)
      .createQueryBuilder('warning')
      .where('warning.userId = :userId', { userId: subject.userId });
    const rows = await keysetPage(builder, 'warning', 'issuedAt', query).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.issuedAt, id: row.id }),
      (row) => row,
    );
  }
}

/**
 * Whose a warning is, for the support module: an appeal names a warning, and
 * only the person warned may appeal it.
 */
@Injectable()
export class AccountWarnings {
  async ownerOf(manager: EntityManager, warningId: string): Promise<string | null> {
    const warning = await manager
      .getRepository(AccountWarningEntity)
      .findOne({ where: { id: warningId }, select: { userId: true } });
    return warning?.userId ?? null;
  }
}
