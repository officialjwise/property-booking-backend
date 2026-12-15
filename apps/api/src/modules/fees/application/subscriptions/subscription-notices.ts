import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { OrganizationNoticeKind } from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { OrganizationNoticeWriter } from '@/modules/organizations/public';
import { OutboxHandlerRegistry, type OutboxEventEntity } from '@/modules/outbox/public';
import { restoreRoute } from './entitlements';
import { SubscriptionEvent, type SubscriptionEventPayload } from './subscription-support';

const amount = (p: SubscriptionEventPayload): string =>
  `${p.totalAmountMinor ?? 0} ${p.currency ?? ''} (minor units)`;

const NOTICES: Record<
  SubscriptionEvent,
  { kind: OrganizationNoticeKind; reason: (payload: SubscriptionEventPayload) => string }
> = {
  [SubscriptionEvent.InvoiceIssued]: {
    kind: OrganizationNoticeKind.SubscriptionInvoiceIssued,
    reason: (p) =>
      p.firstInvoice === true
        ? `The subscription's first invoice, ${amount(p)} for ${p.periodStart} to ${p.periodEnd}, was issued. The subscription starts when it is paid.`
        : `A subscription invoice of ${amount(p)} was issued for ${p.periodStart} to ${p.periodEnd}, due on ${p.periodStart}.`,
  },
  [SubscriptionEvent.InvoicePaid]: {
    kind: OrganizationNoticeKind.SubscriptionInvoicePaid,
    reason: (p) => `The subscription for ${p.periodStart} to ${p.periodEnd} was paid.`,
  },
  [SubscriptionEvent.PaymentOverdue]: {
    kind: OrganizationNoticeKind.SubscriptionPaymentOverdue,
    reason: (p) =>
      p.firstInvoice === true
        ? `The subscription's first invoice, ${amount(p)}, is unpaid (${p.step ?? 'overdue'}). Unpaid by ${p.lapsesOn ?? ''}, the subscription ends without starting.`
        : `The subscription invoice for ${p.periodStart} to ${p.periodEnd}, ${amount(p)}, is unpaid (${p.step ?? 'overdue'}). Its entitlements stay in force until ${p.lapsesOn ?? ''} and end then unless it is paid. Listings are not affected.`,
  },
  [SubscriptionEvent.Lapsed]: {
    kind: OrganizationNoticeKind.SubscriptionLapsed,
    reason: (p) =>
      `The subscription lapsed unpaid and its entitlements ended. Listings are not affected. ${restoreRoute(p.organizationId)}`,
  },
  [SubscriptionEvent.ChargedBack]: {
    kind: OrganizationNoticeKind.SubscriptionChargedBack,
    // A month that had ended before its chargeback, at its end or at an
    // upgrade under the earlier rule (ADR-0010), loses nothing more: only its
    // payment is reversed.
    reason: (p) =>
      p.endsOn !== undefined && p.periodEnd !== undefined && p.endsOn >= p.periodEnd
        ? `The payer's bank charged back the subscription payment of ${amount(p)} for ${p.periodStart} to ${p.periodEnd}, a month that had already ended. The payment was reversed, and nothing else changed. Listings are not affected.`
        : p.upgradedOn !== undefined && p.endsOn !== undefined && p.upgradedOn <= p.endsOn
          ? `The payer's bank charged back the subscription payment of ${amount(p)} for ${p.periodStart} to ${p.periodEnd}, a month the upgrade of ${p.upgradedOn} had already ended. The payment was reversed, and nothing else changed. Listings are not affected.`
          : `The payer's bank charged back the subscription payment of ${amount(p)} for ${p.periodStart} to ${p.periodEnd}. That month stopped covering on ${p.endsOn ?? ''}, and the entitlements it gave ended with it. Listings are not affected. ${restoreRoute(p.organizationId)}`,
  },
  [SubscriptionEvent.Ended]: {
    kind: OrganizationNoticeKind.SubscriptionEnded,
    reason: (p) =>
      p.endReason === 'never_paid'
        ? `The subscription ended because its first invoice was not paid. Nothing was charged. ${restoreRoute(p.organizationId)}`
        : `The subscription ended as cancelled. Listings are not affected. ${restoreRoute(p.organizationId)}`,
  },
};

/**
 * Subscription notices to the organization (ADS-023 to ADS-025, FEE-019): an
 * invoice issued, paid, each step of the dunning sequence, a chargeback, a
 * lapse and an end. Each
 * names what it costs and when, and none is about a listing, because a
 * subscription never changes one. Written once per outbox event, however
 * often it is delivered.
 */
@Injectable()
export class SubscriptionNoticeHandler implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly registry: OutboxHandlerRegistry,
    private readonly notices: OrganizationNoticeWriter,
  ) {}

  onModuleInit(): void {
    for (const eventType of Object.values(SubscriptionEvent)) {
      this.registry.register(eventType, (event) => this.handle(eventType, event));
    }
  }

  async handle(eventType: SubscriptionEvent, event: OutboxEventEntity): Promise<void> {
    const payload = event.payload as unknown as SubscriptionEventPayload;
    const notice = NOTICES[eventType];
    await this.dataSource.transaction(async (manager) => {
      await this.notices.record(manager, {
        organizationId: payload.organizationId,
        kind: notice.kind,
        reason: notice.reason(payload),
        reference: { type: 'subscription', id: payload.subscriptionId },
        details: {
          ...(payload.invoiceId ? { invoiceId: payload.invoiceId } : {}),
          ...(payload.periodStart ? { periodStart: payload.periodStart } : {}),
          ...(payload.periodEnd ? { periodEnd: payload.periodEnd } : {}),
          ...(payload.step ? { step: payload.step } : {}),
          ...(payload.lapsesOn ? { lapsesOn: payload.lapsesOn } : {}),
          ...(payload.endReason ? { endReason: payload.endReason } : {}),
          ...(payload.endsOn ? { endsOn: payload.endsOn } : {}),
          ...(payload.upgradedOn ? { upgradedOn: payload.upgradedOn } : {}),
        },
        sourceEventId: event.id,
      });
    });
  }
}
