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
          availableAt: event.availableAt ?? new Date(),
        }),
      ),
    );
  }
}
