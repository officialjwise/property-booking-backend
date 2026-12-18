import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import {
  ErrorCode,
  PartnerAccessRefusal,
  PartnerScope,
} from '@officialjwise/property-booking-contracts';
import type { Redis } from 'ioredis';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { getCorrelationId, setContextIdentity } from '@/common/correlation/request-context';
import { AppError } from '@/common/errors/app-error';
import { REDIS_CLIENT } from '@/infrastructure/redis/redis.module';
import type { PartnerSubject } from '@/modules/authorization/public';
import { PlatformSettings } from '@/modules/settings/public';
import {
  credentialAuthenticates,
  parsePartnerKey,
  partnerAccessRefusal,
  partnerStandingRefusal,
  secretMatches,
  volumeDay,
  type ScopeFacts,
} from '../domain/partner-rules';
import {
  PartnerAccessLogEntity,
  PartnerCredentialEntity,
  PartnerEntity,
} from '../infrastructure/partner.entities';
import { currentScope, scopeFacts } from './partner-support';

/** One request on the partner surface, as the controller received it. */
export interface PartnerRequest {
  /** The `X-Partner-Key` header, as sent. */
  readonly key: string | undefined;
  readonly method: string;
  /** The route's pattern, never the URL: a cursor is not logged. */
  readonly route: string;
}

/** The partner a request was authenticated as, and what it holds now. */
export interface PartnerCaller {
  readonly partner: PartnerEntity;
  readonly credential: PartnerCredentialEntity;
  readonly scope: ScopeFacts;
  readonly subject: PartnerSubject;
}

/** A partner whose key authenticated, before anything is asked of what it may read. */
type KeyHolder = Pick<PartnerCaller, 'partner' | 'credential'>;

/** What a served request did, for its access log entry. */
export interface Served<T> {
  readonly result: T;
  readonly itemsServed: number;
}

/**
 * Every partner request passes here (PRT-002 to PRT-005, PRT-007, PRT-013).
 *
 * 1. **Authenticated** by its own credential, never a user's: the key's
 *    secret against its stored SHA-256, and the credential not revoked nor
 *    past its rotation overlap. Anything else is `401`.
 * 2. **Allowed now**: the feed on, the partner active, its contract
 *    recorded and in force at this instant, its scope not empty. Decided
 *    from the clock and the records at every request, so a contract's end
 *    disables every credential of the partner with nobody acting and no job
 *    running. Otherwise `403`.
 * 3. **Rate limited per partner**, per minute, in Redis. A limit only: if
 *    Redis cannot answer, the request goes on, and the daily volume below,
 *    which is held in PostgreSQL, still bounds what can be taken.
 * 4. **Within the agreed daily volume**, counted from the access log under
 *    the partner's advisory lock, so concurrent requests cannot together
 *    exceed it. Reading past it is refused `429` and raises an alert, once
 *    a day. A request that serves no listing is not metered.
 * 5. **Logged**, served or refused, with the partner, the credential, the
 *    route, the status, the items served and the correlation id. A served
 *    request's entry is written in the transaction that served it. A request
 *    whose key names no credential is attributable to no partner; the
 *    application log records it, without the key.
 */
@Injectable()
export class PartnerAccess {
  private readonly logger = new Logger(PartnerAccess.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly settings: PlatformSettings,
  ) {}

  async serve<T>(
    request: PartnerRequest,
    work: (manager: EntityManager, caller: PartnerCaller, volumeLeft: number) => Promise<Served<T>>,
  ): Promise<T> {
    const caller = await this.authenticate(request);
    await this.limitRate(request, caller);
    const outcome = await this.within(request, caller, work);
    if (outcome.refused) {
      throw new AppError(
        ErrorCode.PARTNER_VOLUME_EXCEEDED,
        'The agreed daily volume has been read. It renews at midnight UTC.',
        { retryAfterSeconds: secondsToMidnight(this.clock.now()) },
      );
    }
    return outcome.result;
  }

  /**
   * A request that serves no listing: the profile. Authenticated, rate
   * limited and logged like any other, but never refused for the daily
   * volume, which counts listings served, so a partner that has read its
   * volume can still see what it holds.
   */
  async serveUnmetered<T>(request: PartnerRequest, work: (caller: PartnerCaller) => T): Promise<T> {
    const caller = await this.authenticate(request);
    await this.limitRate(request, caller);
    const result = work(caller);
    await this.log(this.dataSource.manager, request, caller, 200, null, 0);
    return result;
  }

  /**
   * The referral report (PRT-021): the partner's own referrals, never a
   * listing. Authenticated, rate limited and logged as the feed is, but
   * asked for what the report needs: referral tracking on, and the partner
   * active with its contract in force. Not the feed, nor a scope: a
   * partner that sends visitors may hold no feed at all. Serves no listing,
   * so it is not metered.
   */
  async serveReferralReport<T>(
    request: PartnerRequest,
    work: (manager: EntityManager, partnerId: string) => Promise<T>,
  ): Promise<T> {
    const holder = await this.authenticateKey(request);
    const { partner, credential } = holder;
    if (!(await this.settings.featureOn('referralTracking'))) {
      await this.logRefusal(request, partner.id, credential.id, 403, ErrorCode.FEATURE_DISABLED);
      throw new AppError(ErrorCode.FEATURE_DISABLED, 'Referral tracking is not enabled.');
    }
    const refusal = partnerStandingRefusal(partner, this.clock.now());
    if (refusal !== null) {
      return this.refuse(request, holder, refusal);
    }
    setContextIdentity({ partnerId: partner.id });
    await this.limitRate(request, holder);
    return this.dataSource.transaction(async (manager) => {
      const result = await work(manager, partner.id);
      await this.log(manager, request, holder, 200, null, 0);
      return result;
    });
  }

  /**
   * The work, in one transaction under the partner's volume lock, logged
   * with it. A failure rolls the work back and is logged on its own, with
   * its status and code, so a refused request is on the log too.
   */
  private async within<T>(
    request: PartnerRequest,
    caller: PartnerCaller,
    work: (manager: EntityManager, caller: PartnerCaller, volumeLeft: number) => Promise<Served<T>>,
  ): Promise<{ refused: true } | { refused: false; result: T }> {
    try {
      return await this.transact(request, caller, work);
    } catch (error) {
      const known = AppError.isAppError(error);
      await this.logRefusal(
        request,
        caller.partner.id,
        caller.credential.id,
        known ? error.httpStatus : 500,
        known ? error.code : ErrorCode.INTERNAL_ERROR,
      );
      throw error;
    }
  }

  private transact<T>(
    request: PartnerRequest,
    caller: PartnerCaller,
    work: (manager: EntityManager, caller: PartnerCaller, volumeLeft: number) => Promise<Served<T>>,
  ): Promise<{ refused: true } | { refused: false; result: T }> {
    return this.dataSource.transaction(async (manager) => {
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext('partner-volume:' || $1))`, [
        caller.partner.id,
      ]);
      const now = this.clock.now();
      const day = volumeDay(now);
      const [served] = await manager.query<Array<{ n: string }>>(
        `SELECT coalesce(sum(items_served), 0)::text AS n FROM partner_access_log
          WHERE partner_id = $1 AND at >= $2::date AND at < $2::date + 1`,
        [caller.partner.id, day],
      );
      const volumeLeft = caller.partner.dailyItemVolume - Number(served!.n);
      if (volumeLeft <= 0) {
        await this.raiseVolumeAlert(manager, caller.partner, day, now);
        await this.log(manager, request, caller, 429, ErrorCode.PARTNER_VOLUME_EXCEEDED, 0);
        return { refused: true as const };
      }
      const done = await work(manager, caller, volumeLeft);
      await this.log(manager, request, caller, 200, null, done.itemsServed);
      return { refused: false as const, result: done.result };
    });
  }

  /** The key against its credential: `401` for anything but a live one. */
  private async authenticateKey(request: PartnerRequest): Promise<KeyHolder> {
    const parts = parsePartnerKey(request.key);
    if (parts === null) {
      throw new AppError(ErrorCode.UNAUTHENTICATED, 'A partner key is required.');
    }
    const manager = this.dataSource.manager;
    const credential = await manager
      .getRepository(PartnerCredentialEntity)
      .findOne({ where: { keyId: parts.keyId } });
    if (credential === null) {
      this.logger.warn({ msg: 'partner key names no credential', route: request.route });
      throw new AppError(ErrorCode.UNAUTHENTICATED, 'A partner key is required.');
    }
    const partner = await manager
      .getRepository(PartnerEntity)
      .findOneOrFail({ where: { id: credential.partnerId } });
    const now = this.clock.now();
    if (
      !secretMatches(parts.secret, credential.secretHash) ||
      !credentialAuthenticates(credential, now)
    ) {
      await this.logRefusal(request, partner.id, credential.id, 401, ErrorCode.UNAUTHENTICATED);
      throw new AppError(ErrorCode.UNAUTHENTICATED, 'A partner key is required.');
    }
    return { partner, credential };
  }

  /** The feed: the key, then the feed on, the partner in force and a scope that is not empty. */
  private async authenticate(request: PartnerRequest): Promise<PartnerCaller> {
    const holder = await this.authenticateKey(request);
    const { partner, credential } = holder;
    const scope = scopeFacts(await currentScope(this.dataSource.manager, partner.id));
    // On in the environment and not switched off, at this request (ADM-030).
    const refusal = partnerAccessRefusal(
      partner,
      scope,
      await this.settings.featureOn('partnerFeed'),
      this.clock.now(),
    );
    if (refusal === PartnerAccessRefusal.FeedOff) {
      await this.logRefusal(request, partner.id, credential.id, 403, ErrorCode.FEATURE_DISABLED);
      throw new AppError(ErrorCode.FEATURE_DISABLED, 'The partner feed is not enabled.');
    }
    if (refusal !== null || scope === null) {
      return this.refuse(request, holder, refusal ?? PartnerAccessRefusal.NoScope);
    }
    setContextIdentity({ partnerId: partner.id });
    return {
      partner,
      credential,
      scope,
      subject: { kind: 'partner', partnerId: partner.id, scopes: [PartnerScope.ListingsRead] },
    };
  }

  /** `403`, logged, saying which of the partner's standing refused it. */
  private async refuse(
    request: PartnerRequest,
    holder: KeyHolder,
    refusal: PartnerAccessRefusal,
  ): Promise<never> {
    await this.logRefusal(
      request,
      holder.partner.id,
      holder.credential.id,
      403,
      ErrorCode.PARTNER_ACCESS_REFUSED,
    );
    throw new AppError(ErrorCode.PARTNER_ACCESS_REFUSED, 'This partner may not read now.', {
      details: [{ field: 'partner', rule: refusal, message: REFUSAL_WORDS[refusal] }],
    });
  }

  /** A fixed window a minute long, counted in Redis. Over the limit: `429`. */
  private async limitRate(request: PartnerRequest, caller: KeyHolder): Promise<void> {
    const now = this.clock.now().getTime();
    const window = Math.floor(now / 60_000);
    const key = `partner-rate:${caller.partner.id}:${window}`;
    let count: number;
    try {
      const results = await this.redis.multi().incr(key).pexpire(key, 120_000).exec();
      count = Number(results?.[0]?.[1] ?? 0);
    } catch (error) {
      this.logger.warn({
        msg: 'partner rate limit unavailable; the daily volume still applies',
        partnerId: caller.partner.id,
        error: error instanceof Error ? error.message : 'unknown',
      });
      return;
    }
    if (count > caller.partner.rateLimitPerMinute) {
      await this.logRefusal(
        request,
        caller.partner.id,
        caller.credential.id,
        429,
        ErrorCode.RATE_LIMITED,
      );
      throw new AppError(ErrorCode.RATE_LIMITED, undefined, {
        retryAfterSeconds: Math.max(1, Math.ceil(((window + 1) * 60_000 - now) / 1000)),
      });
    }
  }

  private async raiseVolumeAlert(
    manager: EntityManager,
    partner: PartnerEntity,
    day: string,
    now: Date,
  ): Promise<void> {
    const raised = await manager.query<Array<{ id: string }>>(
      `INSERT INTO partner_alerts (id, partner_id, kind, day, summary, raised_at)
       VALUES ($1, $2, 'volume_exceeded', $3::date, $4, $5)
       ON CONFLICT (partner_id, kind, day) DO NOTHING
       RETURNING id`,
      [
        randomUUID(),
        partner.id,
        day,
        `Read past its agreed volume of ${partner.dailyItemVolume} listings on ${day}.`,
        now,
      ],
    );
    if (raised.length > 0) {
      // One line a day per partner, at error level, so the alerting that reads
      // the application log fires (PRT-013). The alert row is the record.
      this.logger.error({
        msg: 'partner read past its agreed daily volume',
        partnerId: partner.id,
        day,
        dailyItemVolume: partner.dailyItemVolume,
      });
    }
  }

  private async logRefusal(
    request: PartnerRequest,
    partnerId: string,
    credentialId: string,
    statusCode: number,
    refusal: ErrorCode,
  ): Promise<void> {
    await this.dataSource.manager.getRepository(PartnerAccessLogEntity).insert({
      id: randomUUID(),
      partnerId,
      credentialId,
      method: request.method,
      route: request.route,
      statusCode,
      refusal,
      itemsServed: 0,
      correlationId: getCorrelationId(),
      at: this.clock.now(),
    });
  }

  private async log(
    manager: EntityManager,
    request: PartnerRequest,
    caller: KeyHolder,
    statusCode: number,
    refusal: ErrorCode | null,
    itemsServed: number,
  ): Promise<void> {
    await manager.getRepository(PartnerAccessLogEntity).insert({
      id: randomUUID(),
      partnerId: caller.partner.id,
      credentialId: caller.credential.id,
      method: request.method,
      route: request.route,
      statusCode,
      refusal,
      itemsServed,
      correlationId: getCorrelationId(),
      at: this.clock.now(),
    });
  }
}

const REFUSAL_WORDS: Record<PartnerAccessRefusal, string> = {
  feed_off: 'The partner feed is not enabled.',
  suspended: 'The partner is suspended.',
  no_contract: 'No contract is recorded for the partner.',
  contract_not_started: 'The partner’s contract has not started.',
  contract_ended: 'The partner’s contract has ended.',
  no_scope: 'No scope is approved for the partner: the default scope is empty.',
};

function secondsToMidnight(now: Date): number {
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((midnight - now.getTime()) / 1000));
}
