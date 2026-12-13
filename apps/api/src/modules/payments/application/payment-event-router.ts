import { Injectable, type OnModuleInit } from '@nestjs/common';
import { OutboxHandlerRegistry } from '@/modules/outbox/public';
import type { VerifiedPaymentEvent } from '../domain/payment-gateway';
import { PAYMENT_RECEIVED, PaymentInbox } from './payment-inbox';

/** A module that applies the provider events for the references it issued. */
export interface PaymentEventClaimant {
  /** Read-only: whether the event's provider reference is one this module issued. */
  claims(event: VerifiedPaymentEvent): Promise<boolean>;
  apply(event: VerifiedPaymentEvent): Promise<unknown>;
}

/**
 * Hands each verified provider event to the one module whose payment it is.
 * A reference no claimant recognises goes to the fallback, which records it
 * for reconciliation: an event is never applied twice by two modules, and
 * never dropped (PAY-020).
 *
 * ADR-0010: listing-fee invoices claim their references; the dormant
 * guest-payment path is the fallback, as it was the only consumer before.
 */
@Injectable()
export class PaymentEventRouter implements OnModuleInit {
  private readonly claimants: PaymentEventClaimant[] = [];
  private fallback: ((inboxId: string) => Promise<unknown>) | null = null;

  constructor(
    private readonly inbox: PaymentInbox,
    private readonly handlers: OutboxHandlerRegistry,
  ) {}

  onModuleInit(): void {
    this.handlers.register(PAYMENT_RECEIVED, async (message) => {
      await this.route(message.aggregateId);
    });
  }

  claim(claimant: PaymentEventClaimant): void {
    this.claimants.push(claimant);
  }

  otherwise(handler: (inboxId: string) => Promise<unknown>): void {
    if (this.fallback) {
      throw new Error('A payment event fallback is already registered.');
    }
    this.fallback = handler;
  }

  async route(inboxId: string): Promise<void> {
    const event = await this.inbox.event(inboxId);
    for (const claimant of this.claimants) {
      if (await claimant.claims(event)) {
        await claimant.apply(event);
        return;
      }
    }
    if (!this.fallback) {
      throw new Error('No module applies an unclaimed payment event.');
    }
    await this.fallback(inboxId);
  }
}
