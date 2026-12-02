import { Injectable, Logger } from '@nestjs/common';
import type { OutboxEventEntity } from '../infrastructure/outbox-event.entity';

export type OutboxHandler = (event: OutboxEventEntity) => Promise<void>;

/**
 * Where modules subscribe to domain events.
 *
 * A handler must be idempotent: the relay guarantees at-least-once delivery,
 * never exactly-once, so a handler that cannot tolerate a repeat is wrong.
 * PLT-007 and PLT-010.
 */
@Injectable()
export class OutboxHandlerRegistry {
  private readonly logger = new Logger(OutboxHandlerRegistry.name);
  private readonly handlers = new Map<string, OutboxHandler[]>();

  register(eventType: string, handler: OutboxHandler): void {
    const existing = this.handlers.get(eventType) ?? [];
    existing.push(handler);
    this.handlers.set(eventType, existing);
  }

  handlersFor(eventType: string): readonly OutboxHandler[] {
    return this.handlers.get(eventType) ?? [];
  }

  /**
   * An event nobody handles is delivered, not retried forever. It is logged
   * once so an unwired subscriber is visible rather than silent.
   */
  warnIfUnhandled(eventType: string): void {
    if (this.handlers.has(eventType)) {
      return;
    }
    this.logger.warn(`No handler registered for outbox event type "${eventType}"`);
  }
}
