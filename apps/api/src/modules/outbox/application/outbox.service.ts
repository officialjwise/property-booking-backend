import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { getContext } from '@/common/correlation/request-context';
import { OutboxEventEntity } from '../infrastructure/outbox-event.entity';

export interface DomainEventInput {
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly eventType: string;
  readonly eventVersion?: number;
  readonly payload: Record<string, unknown>;
  /** Delay first delivery, for example a reminder. Defaults to immediately. */
  readonly availableAt?: Date;
  /**
   * The payload carries personal data that exists nowhere else and is needed
   * only to deliver this event, such as the address of an account that was
   * just anonymised. The relay deletes the row once it is delivered, so the
   * data outlives the delivery by no more than a statement. A payload should
   * carry identifiers only; this is for the case where none is left.
   */
  readonly eraseOnDelivery?: boolean;
}

/**
 * The only way to emit a domain event.
 *
 * `publish` demands an `EntityManager` rather than accepting an optional one,
 * because an event published outside the transaction that caused it defeats
 * the entire point of an outbox. PLT-006 and PLT-008.
 */
@Injectable()
export class OutboxService {
  async publish(event: DomainEventInput, manager: EntityManager): Promise<void> {
    await this.publishAll([event], manager);
  }

  async publishAll(events: readonly DomainEventInput[], manager: EntityManager): Promise<void> {
    if (events.length === 0) {
      return;
    }
    const correlationId = getContext()?.correlationId ?? 'no-correlation-id';

    const repository = manager.getRepository(OutboxEventEntity);

    await repository.save(
      events.map((event) =>
        repository.create({
          aggregateType: event.aggregateType,
          aggregateId: event.aggregateId,
          eventType: event.eventType,
          eventVersion: event.eventVersion ?? 1,
          payload: event.payload,
          correlationId,
          status: 'pending' as const,
          attempts: 0,
          eraseOnDelivery: event.eraseOnDelivery ?? false,
          // An immediate event takes the column default, the database's own
          // now(), because the relay decides what is due by the database
          // clock. Stamping it from this process instead made delivery depend
          // on clock skew between the two: an event could be committed and
          // still not be due when the relay looked.
          ...(event.availableAt ? { availableAt: event.availableAt } : {}),
        }),
      ),
    );
  }
}
