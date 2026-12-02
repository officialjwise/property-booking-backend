/**
 * The outbox module's public surface. Other modules import from here and
 * nowhere else inside this folder.
 */
export { OutboxModule } from './outbox.module';
export { OutboxService, type DomainEventInput } from './application/outbox.service';
export { OutboxHandlerRegistry, type OutboxHandler } from './application/outbox-handler.registry';
export { OutboxRelayService } from './application/outbox-relay.service';
// Exported as a value, not only a type: the data source registry needs the
// constructor to build TypeORM's metadata.
export { OutboxEventEntity } from './infrastructure/outbox-event.entity';
export type { OutboxStatus } from './infrastructure/outbox-event.entity';
