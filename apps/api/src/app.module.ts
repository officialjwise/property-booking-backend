import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ClockModule } from './common/clock/clock.module';
import { AllExceptionsFilter } from './common/errors/all-exceptions.filter';
import { IdempotencyInterceptor } from './common/idempotency/idempotency.interceptor';
import { IdempotencyModule } from './common/idempotency/idempotency.module';
import { LoggingModule } from './common/logging/logging.module';
import { APP_CONFIG, type AppConfig } from './config/app-config';
import { AppConfigModule } from './config/config.module';
import { DatabaseModule } from './infrastructure/database/database.module';
import { RedisModule } from './infrastructure/redis/redis.module';
import { AuditModule } from './modules/audit/public';
import { HealthModule } from './modules/health/health.module';
import { OutboxModule } from './modules/outbox/public';

/**
 * The composition root.
 *
 * Platform concerns first, then domain modules. Each domain module added in a
 * later phase appears in the list below and nowhere else: a module is never
 * imported into another module's internals.
 */
@Module({
  imports: [
    /* platform */
    AppConfigModule,
    ClockModule,
    LoggingModule,
    DatabaseModule,
    RedisModule,
    ScheduleModule.forRoot(),
    ThrottlerModule.forRootAsync({
      imports: [AppConfigModule],
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => ({
        throttlers: [
          {
            name: 'default',
            // Throttler takes milliseconds.
            ttl: config.throttle.ttlSeconds * 1_000,
            limit: config.throttle.limit,
          },
        ],
      }),
    }),

    /* cross-cutting */
    AuditModule,
    OutboxModule,
    IdempotencyModule,

    /* domain modules. Phase 1 adds identity and access here. */
    HealthModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
  ],
})
export class AppModule {}
