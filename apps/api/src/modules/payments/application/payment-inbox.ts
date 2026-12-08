import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { AuditAction, ErrorCode } from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, validationFailed } from '@/common/errors/app-error';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { OutboxService } from '@/modules/outbox/public';
import {
  PAYMENT_GATEWAY,
  type PaymentGateway,
  type VerifiedPaymentEvent,
} from '../domain/payment-gateway';

export const PAYMENT_RECEIVED = 'payment.received';

@Injectable()
export class PaymentInbox {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async accept(
    raw: Buffer | undefined,
    signature: string | undefined,
  ): Promise<{ inboxId: string; duplicate: boolean }> {
    if (!this.config.features.payments)
      throw new AppError(ErrorCode.FEATURE_DISABLED, 'Payments are disabled.');
    if (!Buffer.isBuffer(raw) || !signature || !this.gateway.verify(raw, signature)) {
      await this.audit.record({
        action: AuditAction.PaymentSignatureRejected,
        actorType: 'system',
        targetType: 'payment_gateway',
        targetId: this.gateway.provider,
      });
      throw new AppError(
        ErrorCode.WEBHOOK_SIGNATURE_INVALID,
        'The event signature is invalid or expired.',
      );
    }
    const event = this.gateway.decode(raw);
    if (!event)
      throw validationFailed([
        {
          field: 'body',
          rule: 'payment_event',
          message: 'The body is not a supported payment event.',
        },
      ]);
    return this.db.transaction(async (manager) => {
      const deliveryId = randomUUID();
      const inserted = await manager.query<{ id: string }[]>(
        `INSERT INTO payment_inbox(id,provider,event_id)
        VALUES ($1,$2,$3) ON CONFLICT (provider,event_id) DO NOTHING RETURNING id`,
        [deliveryId, event.provider, event.id],
      );
      const duplicate = inserted.length === 0;
      const [inbox] = duplicate
        ? await manager.query<{ id: string }[]>(
            'SELECT id FROM payment_inbox WHERE provider=$1 AND event_id=$2',
            [event.provider, event.id],
          )
        : inserted;
      const inboxId = inbox!.id;
      await manager.query(
        'INSERT INTO payment_deliveries(id,inbox_id,raw_body,signature,received_at) VALUES ($1,$2,$3,$4,$5)',
        [deliveryId, inboxId, raw, signature, this.clock.now()],
      );
      if (!duplicate)
        await this.outbox.publish(
          {
            aggregateType: 'payment_inbox',
            aggregateId: inboxId,
            eventType: PAYMENT_RECEIVED,
            payload: { inboxId },
          },
          manager,
        );
      return { inboxId, duplicate };
    });
  }

  /** The first accepted delivery is immutable. Signature freshness was checked on receipt. */
  async event(inboxId: string): Promise<VerifiedPaymentEvent> {
    const [row] = await this.db.query<{ raw_body: Buffer }[]>(
      'SELECT raw_body FROM payment_deliveries WHERE id=$1 AND inbox_id=id',
      [inboxId],
    );
    const event = row && this.gateway.decode(row.raw_body);
    if (!event) throw new Error('Verified payment inbox entry is unreadable.');
    return event;
  }
}
