import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { UserStatus } from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { OutboxHandlerRegistry, type OutboxEventEntity } from '@/modules/outbox/public';
import { EMAIL_SENDER, type EmailSender } from '../../domain/ports';
import { UserEntity } from '../../infrastructure/entities/user.entity';
import { OneTimeTokenService } from '../shared/one-time-token.service';
import { ALL_EMAIL_LINKS, type EmailLink } from './email-links';
import {
  accountClosedEmail,
  existingAccountNoticeEmail,
  securityNoticeEmail,
  type RenderedEmail,
} from './email-templates';
import { IdentityEvent, SecurityNotice } from './identity-events';

/**
 * Sends identity emails from committed outbox events.
 *
 * Delivery is at least once, so every handler is idempotent in effect: it
 * re-reads current state and sends nothing for a token that is no longer live
 * or an account that has moved on. A duplicate delivery sends a duplicate
 * email at worst, never a stale or wrong one.
 */
@Injectable()
export class IdentityEmailNotifications implements OnModuleInit {
  constructor(
    private readonly registry: OutboxHandlerRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly tokens: OneTimeTokenService,
    @Inject(EMAIL_SENDER) private readonly sender: EmailSender,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    for (const link of ALL_EMAIL_LINKS) {
      this.registry.register(link.event, (event) => this.sendLink(link, event));
    }
    this.registry.register(IdentityEvent.ExistingAccountRegistrationAttempted, (event) =>
      this.sendToAccount(event, () => existingAccountNoticeEmail(this.config.http.webAppUrl)),
    );
    this.registry.register(IdentityEvent.SecurityNoticeRaised, (event) =>
      this.sendToAccount(event, () => securityNoticeEmail(noticeOf(event))),
    );
    this.registry.register(IdentityEvent.LatePaymentNotice, (event) =>
      this.sendToAccount(event, () => ({
        template: 'late_booking_payment',
        subject: 'Your payment arrived after your hold ended',
        text: `We received a payment for booking ${stringField(event, 'reference')} after its hold ended. The stay is unconfirmed. Our finance team will review the payment.`,
      })),
    );
    this.registry.register(IdentityEvent.ReservationRequested, (event) =>
      this.sendToAccount(event, () => ({
        template: 'reservation_requested',
        subject: 'A guest asked to reserve a stay',
        text:
          `A guest asked to reserve stay ${stringField(event, 'reference')}. Accept or decline it ` +
          `by ${stringField(event, 'respondBy')} (UTC). If nobody answers by then, the request ` +
          'expires and the nights are released.',
      })),
    );
    this.registry.register(IdentityEvent.ReservationAmended, (event) =>
      this.sendToAccount(event, () => ({
        template: 'reservation_amended',
        subject: 'A guest changed the dates of a stay',
        text:
          `The guest changed stay ${stringField(event, 'reference')} to arrive on ` +
          `${stringField(event, 'arrival')} and leave on ${stringField(event, 'departure')}. ` +
          (typeof event.payload['respondBy'] === 'string'
            ? `It still needs your answer on the new dates by ${stringField(event, 'respondBy')} ` +
              '(UTC), or it expires and the nights are released.'
            : 'It stays confirmed, on the new dates.'),
      })),
    );
    this.registry.register(IdentityEvent.ReservationAccepted, (event) =>
      this.sendToAccount(event, () => ({
        template: 'reservation_accepted',
        subject: 'Your stay is confirmed',
        text:
          `Your request for stay ${stringField(event, 'reference')} was accepted. You settle ` +
          'payment directly with the host; nothing is charged through us.',
      })),
    );
    this.registry.register(IdentityEvent.ReservationDeclined, (event) =>
      this.sendToAccount(event, () => ({
        template: 'reservation_declined',
        subject: 'Your stay request was declined',
        text:
          `Your request for stay ${stringField(event, 'reference')} was declined. The host said: ` +
          `${stringField(event, 'reason')}`,
      })),
    );
    this.registry.register(IdentityEvent.ReservationExpired, (event) =>
      this.sendToAccount(event, () => ({
        template: 'reservation_expired',
        subject: 'Your stay request expired',
        text:
          `Nobody answered your request for stay ${stringField(event, 'reference')} in time, so ` +
          'it has expired and the dates were released. You can ask for them again.',
      })),
    );
    this.registry.register(IdentityEvent.PayoutDetailsChanged, (event) =>
      this.sendToAccount(event, () => ({
        template: 'payout_details_changed',
        subject: 'Your organization’s payout details were changed',
        text:
          `The account that ${stringField(event, 'organizationName')} is paid out to was changed ` +
          `to one ending ${stringField(event, 'accountEnding')}. Payouts are paused until the new ` +
          'details are verified. If you did not expect this change, contact support at once.',
      })),
    );
    this.registry.register(IdentityEvent.AccountClosed, (event) => this.sendClosureNotice(event));
  }

  private async sendLink(link: EmailLink, event: OutboxEventEntity): Promise<void> {
    const token = await this.tokens.findLiveById(
      this.dataSource.manager,
      stringField(event, 'tokenId'),
    );
    if (!token) {
      return; // used, superseded or expired before delivery: a dead link helps nobody
    }
    const user = await this.dataSource.getRepository(UserEntity).findOneBy({ id: token.userId });
    if (!user?.email || user.status !== link.accountStatus) {
      return;
    }
    const rendered = link.render(
      this.config.http.webAppUrl,
      this.tokens.rebuild(token.id, link.purpose),
    );
    await this.sender.send({ to: user.email, userId: user.id, ...rendered });
  }

  /**
   * The account no longer has an address, so the notice goes to the one the
   * event carries. It is sent only for an account that is in fact closed: the
   * event commits with the closure, so anything else means a row was written
   * by hand, and nothing is sent. The relay then deletes the row.
   */
  private async sendClosureNotice(event: OutboxEventEntity): Promise<void> {
    const to = stringField(event, 'email');
    const user = await this.dataSource
      .getRepository(UserEntity)
      .findOneBy({ id: event.aggregateId });
    if (user?.status !== UserStatus.Closed) {
      return;
    }
    await this.sender.send({ to, userId: user.id, ...accountClosedEmail() });
  }

  private async sendToAccount(
    event: OutboxEventEntity,
    render: () => RenderedEmail,
  ): Promise<void> {
    const user = await this.dataSource
      .getRepository(UserEntity)
      .findOneBy({ id: event.aggregateId });
    if (!user?.email || user.status === UserStatus.Closed) {
      return;
    }
    await this.sender.send({ to: user.email, userId: user.id, ...render() });
  }
}

/**
 * Thrown, not ignored: the relay retries a failing handler and eventually
 * dead-letters it where an operator will see it.
 */
function stringField(event: OutboxEventEntity, field: string): string {
  const value = event.payload[field];
  if (typeof value !== 'string') {
    throw new Error(`Outbox event ${event.eventType} is missing "${field}"`);
  }
  return value;
}

function noticeOf(event: OutboxEventEntity): SecurityNotice {
  const notice = stringField(event, 'notice');
  const known: readonly string[] = Object.values(SecurityNotice);
  if (!known.includes(notice)) {
    throw new Error(`Outbox event ${event.eventType} names an unknown notice "${notice}"`);
  }
  return notice as SecurityNotice;
}
