import { Global, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AppConfigModule } from '@/config/config.module';

export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

/**
 * One Redis client for the process.
 *
 * Redis carries caches, rate limit counters and, later, queues. It is never
 * the source of truth for money or inventory, so a Redis outage degrades
 * throughput and defers background work. It does not make the system wrong.
 */
@Global()
@Module({
  imports: [AppConfigModule],
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): Redis => {
        const logger = new Logger('Redis');
        const client = new Redis(config.redis.url, {
          maxRetriesPerRequest: 2,
          enableReadyCheck: true,
          lazyConnect: false,
          retryStrategy: (times) => Math.min(times * 200, 5_000),
        });
        client.on('error', (error: Error) => {
          // Logged, never thrown: a Redis blip must not take the API down.
          logger.warn(`Redis error: ${error.message}`);
        });
        return client;
      },
    },
  ],
  exports: [REDIS_CLIENT],
})
export class RedisModule implements OnApplicationShutdown {
  async onApplicationShutdown(): Promise<void> {
    // The client is closed by the provider's own lifecycle in Nest 12; this
    // hook exists so the module participates in graceful shutdown ordering.
    await Promise.resolve();
  }
}
