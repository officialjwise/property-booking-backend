import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  MfaResetStatus,
  PlatformRole,
  SessionRevocationReason,
  UserStatus,
  type CursorPage,
  type MfaResetsQuery,
} from '@officialjwise/property-booking-contracts';
import { Brackets, DataSource, In, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { conflict, notFound } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { MfaFactorEntity } from '../../infrastructure/entities/mfa-factor.entity';
import { MfaResetRequestEntity } from '../../infrastructure/entities/mfa-reset-request.entity';
import { RecoveryCodesService } from '../mfa/recovery-codes.service';
import { SecurityNotice } from '../notifications/identity-events';
import { SessionRevoker } from '../sessions/session-revoker';
import { lockAccountForChange } from '../shared/account-locks';
import { platformRolesOf } from '../shared/current-standing';
import type { RequestOrigin } from '../shared/request-origin';
import { StaffActions } from './staff-actions';

/** How long a request waits for its second administrator before it lapses. */
export const MFA_RESET_LIFETIME_MS = 24 * 3_600_000;

/** A reset request, with its status as it stands at the moment it was read. */
export interface MfaResetRecord {
  readonly request: MfaResetRequestEntity;
  readonly status: MfaResetStatus;
}

/** A pending request past its time is expired, from the instant it lapsed. */
export function mfaResetStatusAt(request: MfaResetRequestEntity, now: Date): MfaResetStatus {
  return request.status === MfaResetStatus.Pending && request.expiresAt.getTime() <= now.getTime()
    ? MfaResetStatus.Expired
    : request.status;
}

const record = (request: MfaResetRequestEntity, now: Date): MfaResetRecord => ({
  request,
  status: mfaResetStatusAt(request, now),
});

const STAFF_ACCOUNT =
  'A staff account keeps its two-step verification: its staff roles depend on it. Take the roles away first.';

async function activeFactorCount(manager: EntityManager, userId: string): Promise<number> {
  return manager.getRepository(MfaFactorEntity).count({ where: { userId, status: 'active' } });
}

/**
 * Closes the account's pending request if it has lapsed, as of the instant
 * it lapsed, so that a new one can be asked for.
 */
async function closeLapsed(manager: EntityManager, userId: string, now: Date): Promise<void> {
  await manager
    .createQueryBuilder()
    .update(MfaResetRequestEntity)
    .set({ status: MfaResetStatus.Expired, decidedAt: () => 'expires_at' })
    .where('user_id = :userId AND status = :pending AND expires_at <= :now', {
      userId,
      pending: MfaResetStatus.Pending,
      now,
    })
    .execute();
}

/**
 * Finds a request and locks it for a decision, under the account's own lock
 * taken first, in the order every change to an account takes them. Refuses
 * anything but a request still waiting.
 */
async function lockPending(
  manager: EntityManager,
  request: MfaResetRequestEntity,
  now: Date,
): Promise<MfaResetRequestEntity> {
  await lockAccountForChange(manager, request.userId);
  const locked = (await manager.getRepository(MfaResetRequestEntity).findOne({
    where: { id: request.id },
    lock: { mode: 'pessimistic_write' },
  }))!;
  const status = mfaResetStatusAt(locked, now);
  if (status === MfaResetStatus.Expired) {
    throw conflict('This request lapsed before anyone completed it. Ask again.');
  }
  if (status !== MfaResetStatus.Pending) {
    throw conflict(`This request has already been ${status}.`);
  }
  return locked;
}

/**
 * `POST /admin/users/{userId}/mfa-resets`. ACC-030, the first of two people.
 *
 * An administrator or support agent, freshly re-authenticated, asks for a
 * person's two-step verification to be reset: usually the person lost their
 * authenticator and their recovery codes, and has no other way back in.
 * Nothing on the account changes yet. Its owner is told at once, at the
 * account's own address, so a request made for someone impersonating them
 * does not go unnoticed for the day it waits.
 *
 * A staff account is refused: its roles depend on its second factor, and the
 * database refuses to remove that factor while it holds one
 * (`mfa_factors_staff_keep_one`).
 */
@Injectable()
export class RequestMfaResetUseCase {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly staff: StaffActions,
    private readonly authorization: AuthorizationService,
  ) {}

  execute(
    subject: UserSubject,
    userId: string,
    reason: string,
    origin: RequestOrigin,
  ): Promise<MfaResetRecord> {
    return this.staff.run(subject, async (manager, actor) => {
      // Authorized before the account is looked up, so the answer to someone
      // without the standing never depends on whether the account exists.
      const platformRoles = await platformRolesOf(manager, userId);
      this.authorization.ensure(actor, Action.MfaResetRequest, {
        type: 'managed_account',
        id: userId,
        platformRoles,
      });
      const user = await lockAccountForChange(manager, userId);
      if (!user) {
        throw notFound('Account');
      }
      if (user.status !== UserStatus.Active) {
        throw conflict('Only an active account can have its two-step verification reset.');
      }
      if (platformRoles.length > 0) {
        throw conflict(STAFF_ACCOUNT);
      }
      if ((await activeFactorCount(manager, userId)) === 0) {
        throw conflict('Two-step verification is not on for this account.');
      }

      const now = this.clock.now();
      await closeLapsed(manager, userId, now);
      const requests = manager.getRepository(MfaResetRequestEntity);
      if ((await requests.count({ where: { userId, status: MfaResetStatus.Pending } })) > 0) {
        throw conflict('A reset of this account is already waiting for an administrator.');
      }
      const request = requests.create({
        id: randomUUID(),
        userId,
        status: MfaResetStatus.Pending,
        reason,
        requestedBy: actor.userId,
        requestedAt: now,
        expiresAt: new Date(now.getTime() + MFA_RESET_LIFETIME_MS),
        decidedBy: null,
        decidedAt: null,
        identityCheck: null,
        refusalReason: null,
      });
      await requests.insert(request);
      await this.staff.record(manager, {
        actor,
        action: AuditAction.AuthMfaResetRequested,
        targetUserId: userId,
        notice: SecurityNotice.MfaResetRequested,
        origin,
        reason,
        metadata: { resetId: request.id, expiresAt: request.expiresAt.toISOString() },
      });
      return record(request, now);
    });
  }
}

/**
 * `POST /admin/mfa-resets/{resetId}/approvals`. ACC-030, the second person.
 *
 * A platform administrator who did not ask, freshly re-authenticated, having
 * checked the person's identity out of band, completes the reset, saying how
 * the identity was checked. In one transaction:
 * - every second factor on the account is removed and its secret erased;
 * - its recovery codes are discarded;
 * - every session on it ends, so whoever holds one signs in again;
 * - the audit trail records who asked, who completed it, why, and how the
 *   identity was checked;
 * - the owner is told at the account's own address.
 *
 * The person then signs in with their password alone and sets up a new
 * authenticator. The database refuses a completion by the asker, by the
 * person themselves, without an identity check, or after the request lapsed.
 */
@Injectable()
export class ApproveMfaResetUseCase {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly staff: StaffActions,
    private readonly authorization: AuthorizationService,
    private readonly recoveryCodes: RecoveryCodesService,
    private readonly revoker: SessionRevoker,
  ) {}

  execute(
    subject: UserSubject,
    resetId: string,
    identityCheck: string,
    origin: RequestOrigin,
  ): Promise<MfaResetRecord> {
    return this.staff.run(subject, async (manager, actor) => {
      const found = await manager.getRepository(MfaResetRequestEntity).findOneBy({ id: resetId });
      if (!found) {
        throw notFound('Reset request');
      }
      const platformRoles = await platformRolesOf(manager, found.userId);
      this.authorization.ensure(actor, Action.MfaResetApprove, {
        type: 'mfa_reset_request',
        userId: found.userId,
        requestedBy: found.requestedBy,
        platformRoles,
      });
      const now = this.clock.now();
      const request = await lockPending(manager, found, now);
      if (platformRoles.length > 0) {
        throw conflict(STAFF_ACCOUNT);
      }

      const factors = manager.getRepository(MfaFactorEntity);
      const live = await factors.find({
        where: { userId: request.userId, status: In(['pending', 'active']) },
        lock: { mode: 'pessimistic_write' },
      });
      if (live.length > 0) {
        await factors.update(
          { id: In(live.map((factor) => factor.id)) },
          { status: 'removed', secretCiphertext: null, removedAt: now },
        );
      }
      await this.recoveryCodes.discardAll(manager, request.userId);
      const sessionsEnded = await this.revoker.revokeAll(
        manager,
        request.userId,
        SessionRevocationReason.MfaChanged,
      );

      const completed: Partial<MfaResetRequestEntity> = {
        status: MfaResetStatus.Completed,
        decidedBy: actor.userId,
        decidedAt: now,
        identityCheck,
      };
      await manager.getRepository(MfaResetRequestEntity).update({ id: request.id }, completed);
      await this.staff.record(manager, {
        actor,
        action: AuditAction.AuthMfaReset,
        actorRole: PlatformRole.Administrator,
        targetUserId: request.userId,
        notice: SecurityNotice.MfaReset,
        origin,
        reason: request.reason,
        metadata: {
          resetId: request.id,
          requestedBy: request.requestedBy,
          identityCheck,
          factorsRemoved: live.length,
          sessionsEnded,
        },
      });
      return record({ ...request, ...completed }, now);
    });
  }
}

/**
 * `POST /admin/mfa-resets/{resetId}/refusals`. ACC-030. Any administrator or
 * support agent who could have asked refuses a waiting request, the asker
 * included, which withdraws it. Nothing on the account changes; its owner is
 * told, having been told it was asked for.
 */
@Injectable()
export class RefuseMfaResetUseCase {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly staff: StaffActions,
    private readonly authorization: AuthorizationService,
  ) {}

  execute(
    subject: UserSubject,
    resetId: string,
    reason: string,
    origin: RequestOrigin,
  ): Promise<MfaResetRecord> {
    return this.staff.run(subject, async (manager, actor) => {
      const found = await manager.getRepository(MfaResetRequestEntity).findOneBy({ id: resetId });
      if (!found) {
        throw notFound('Reset request');
      }
      this.authorization.ensure(actor, Action.MfaResetRefuse, {
        type: 'mfa_reset_request',
        userId: found.userId,
        requestedBy: found.requestedBy,
        platformRoles: await platformRolesOf(manager, found.userId),
      });
      const now = this.clock.now();
      const request = await lockPending(manager, found, now);
      const refused: Partial<MfaResetRequestEntity> = {
        status: MfaResetStatus.Refused,
        decidedBy: actor.userId,
        decidedAt: now,
        refusalReason: reason,
      };
      await manager.getRepository(MfaResetRequestEntity).update({ id: request.id }, refused);
      await this.staff.record(manager, {
        actor,
        action: AuditAction.AuthMfaResetRefused,
        targetUserId: request.userId,
        notice: SecurityNotice.MfaResetRefused,
        origin,
        reason,
        metadata: { resetId: request.id, requestedBy: request.requestedBy },
      });
      return record({ ...request, ...refused }, now);
    });
  }
}

/**
 * `GET /admin/mfa-resets`. ACC-030. The requests, oldest first; with
 * `status=pending`, the second administrator's queue. A pending request past
 * its time is listed as expired, and only as expired.
 */
@Injectable()
export class ListMfaResetsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, query: MfaResetsQuery): Promise<CursorPage<MfaResetRecord>> {
    this.authorization.ensure(subject, Action.MfaResetRead, { type: 'platform_setting' });
    const now = this.clock.now();
    const builder = this.dataSource.manager
      .getRepository(MfaResetRequestEntity)
      .createQueryBuilder('reset');
    if (query.userId) {
      builder.andWhere('reset.userId = :userId', { userId: query.userId });
    }
    if (query.status === MfaResetStatus.Pending) {
      builder.andWhere('reset.status = :pending AND reset.expiresAt > :now', {
        pending: MfaResetStatus.Pending,
        now,
      });
    } else if (query.status === MfaResetStatus.Expired) {
      builder.andWhere(
        new Brackets((lapsed) => {
          lapsed
            .where('reset.status = :expired', { expired: MfaResetStatus.Expired })
            .orWhere('(reset.status = :pending AND reset.expiresAt <= :now)', {
              pending: MfaResetStatus.Pending,
              now,
            });
        }),
      );
    } else if (query.status) {
      builder.andWhere('reset.status = :status', { status: query.status });
    }
    const rows = await keysetPage(builder, 'reset', 'requestedAt', query, 'ASC').getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.requestedAt, id: row.id }),
      (row) => record(row, now),
    );
  }
}
