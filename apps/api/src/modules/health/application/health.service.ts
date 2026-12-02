import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  API_VERSION,
  HealthStatus,
  asIsoDateTime,
  type BuildInfoResponse,
  type DependencyHealth,
  type LivenessResponse,
  type ReadinessResponse,
} from '@officialjwise/property-booking-contracts';
import type { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { REDIS_CLIENT } from '@/infrastructure/redis/redis.module';

const CHECK_TIMEOUT_MS = 2_000;

@Injectable()
export class HealthService {
  private readonly startedAt: Date;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    this.startedAt = this.clock.now();
  }

  /** Liveness answers one question: is this process still running? */
  liveness(): LivenessResponse {
    return {
      status: HealthStatus.Ok,
      uptimeSeconds: Math.floor((this.clock.nowMs() - this.startedAt.getTime()) / 1_000),
    };
  }

  /**
   * Readiness answers a different question: should traffic be routed here?
   *
   * Postgres is required, so losing it makes the instance not ready. Redis is
   * not: without it the API still serves correct reads and writes, so it
   * reports degraded and stays in the rotation.
   */
  async readiness(): Promise<ReadinessResponse> {
    const [database, redis] = await Promise.all([this.checkDatabase(), this.checkRedis()]);
    const dependencies: DependencyHealth[] = [database, redis];

    const status =
      database.status === HealthStatus.Down
        ? HealthStatus.Down
        : dependencies.some((item) => item.status !== HealthStatus.Ok)
          ? HealthStatus.Degraded
          : HealthStatus.Ok;

    return { status, dependencies, checkedAt: asIsoDateTime(this.clock.now()) };
  }

  info(version: string): BuildInfoResponse {
    return {
      name: 'property-booking-backend',
      version,
      apiVersion: API_VERSION,
      commit: this.config.commit,
      environment: this.config.env,
      startedAt: asIsoDateTime(this.startedAt),
    };
  }

  private async checkDatabase(): Promise<DependencyHealth> {
    const started = Date.now();
    try {
      await withTimeout(this.dataSource.query('SELECT 1'), CHECK_TIMEOUT_MS);
      return { name: 'postgres', status: HealthStatus.Ok, latencyMs: Date.now() - started };
    } catch {
      // The reason is deliberately vague: this endpoint is often public.
      return { name: 'postgres', status: HealthStatus.Down, detail: 'unreachable' };
    }
  }

  private async checkRedis(): Promise<DependencyHealth> {
    const started = Date.now();
    try {
      await withTimeout(this.redis.ping(), CHECK_TIMEOUT_MS);
      return { name: 'redis', status: HealthStatus.Ok, latencyMs: Date.now() - started };
    } catch {
      return {
        name: 'redis',
        status: HealthStatus.Degraded,
        detail: 'unreachable, background work is deferred',
      };
    }
  }
}

function withTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) =>
      setTimeout(() => reject(new Error('health check timed out')), milliseconds).unref(),
    ),
  ]);
}
