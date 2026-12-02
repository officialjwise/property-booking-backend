import { Inject, Injectable } from '@nestjs/common';
import type { SessionRevocationReason } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { SessionEntity } from '../../infrastructure/entities/session.entity';

/**
 * Ends sessions. Revocation is checked on every request, so it takes effect
 * on the very next call. Both operations are conditional updates, so they are
 * idempotent and safe to race.
 */
@Injectable()
export class SessionRevoker {
  constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  /** True when this call revoked it; false when it was already revoked or does not exist. */
  async revoke(
    manager: EntityManager,
    sessionId: string,
    reason: SessionRevocationReason,
  ): Promise<boolean> {
    const result = await manager
      .createQueryBuilder()
      .update(SessionEntity)
      .set({ status: 'revoked', revokedAt: this.clock.now(), revocationReason: reason })
      .where('id = :sessionId AND status = :active', { sessionId, active: 'active' })
      .execute();
    return result.affected === 1;
  }

  /** Every live session of a person, optionally sparing the one making the request. */
  async revokeAll(
    manager: EntityManager,
    userId: string,
    reason: SessionRevocationReason,
    options: { readonly except?: string } = {},
  ): Promise<number> {
    const query = manager
      .createQueryBuilder()
      .update(SessionEntity)
      .set({ status: 'revoked', revokedAt: this.clock.now(), revocationReason: reason })
      .where('user_id = :userId AND status = :active', { userId, active: 'active' });
    if (options.except) {
      query.andWhere('id <> :except', { except: options.except });
    }
    const result = await query.execute();
    return result.affected ?? 0;
  }
}
