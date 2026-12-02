import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OutboxHandlerRegistry } from './application/outbox-handler.registry';
import { OutboxRelayService } from './application/outbox-relay.service';
import { OutboxService } from './application/outbox.service';
import { OutboxEventEntity } from './infrastructure/outbox-event.entity';

@Module({
  imports: [TypeOrmModule.forFeature([OutboxEventEntity])],
  providers: [OutboxService, OutboxRelayService, OutboxHandlerRegistry],
  exports: [OutboxService, OutboxRelayService, OutboxHandlerRegistry],
})
export class OutboxModule {}
