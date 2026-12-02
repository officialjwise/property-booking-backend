import { Inject, Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { OutboxService } from '@/modules/outbox/public';
import { OneTimeTokenService } from '../shared/one-time-token.service';
import type { EmailLink } from './email-links';
import { USER_AGGREGATE } from './identity-events';

/** A second request inside this window does not send a second email. */
const RESEND_COOLDOWN_SECONDS = 60;

/**
 * Issues a one-time link and schedules the email that carries it.
 *
 * Rate limited per account: a second request within the cooldown sends
 * nothing, which stops a script from flooding someone's inbox through the
 * registration or reset form (the per-address throttle cannot, against many
 * addresses). Call it inside a transaction holding the account's row lock, so
 * two concurrent requests cannot both pass the cooldown check.
 */
@Injectable()
export class EmailLinkIssuer {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly tokens: OneTimeTokenService,
    private readonly outbox: OutboxService,
  ) {}

  /** False when a link went out moments ago and this request was absorbed. */
  async issue(manager: EntityManager, userId: string, link: EmailLink): Promise<boolean> {
    const latest = await this.tokens.latestLiveIssuedAt(manager, userId, link.purpose);
    if (latest && this.clock.nowMs() - latest.getTime() < RESEND_COOLDOWN_SECONDS * 1_000) {
      return false;
    }

    const issued = await this.tokens.issue(manager, userId, link.purpose);
    await this.outbox.publish(
      {
        aggregateType: USER_AGGREGATE,
        aggregateId: userId,
        eventType: link.event,
        payload: { tokenId: issued.id },
      },
      manager,
    );
    return true;
  }
}
