import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { ErrorCode } from '@officialjwise/property-booking-contracts';
import { DataSource, QueryFailedError } from 'typeorm';
import { CLOCK, type Clock } from '../clock/clock';
import { AppError } from '../errors/app-error';
import { IdempotencyRecordEntity } from './idempotency-record.entity';

/** How long a key is remembered. After this a reused key is treated as new. */
const RETENTION_HOURS = 24;

export interface IdempotencyClaim {
  readonly outcome: 'claimed' | 'replay';
  readonly recordId: string;
  readonly replayStatus?: number;
  readonly replayBody?: unknown;
}

@Injectable()
export class IdempotencyService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /**
   * Canonical digest of the request body.
   *
   * Keys are sorted so that `{a:1,b:2}` and `{b:2,a:1}` are the same request,
   * which they are. Without this a client that serialises its object in a
   * different order on retry would be told its key conflicts.
   */
  digest(body: unknown): string {
    return canonicalDigest(body);
  }

  /**
   * Try to claim the key.
   *
   * The unique index does the arbitration. Everything else here is reading the
   * outcome of that one insert.
   */
  async claim(input: {
    key: string;
    endpoint: string;
    subjectId: string;
    requestDigest: string;
  }): Promise<IdempotencyClaim> {
    const repository = this.dataSource.getRepository(IdempotencyRecordEntity);
    const expiresAt = new Date(this.clock.nowMs() + RETENTION_HOURS * 3_600_000);

    try {
      const inserted = await repository.insert({
        idempotencyKey: input.key,
        endpoint: input.endpoint,
        subjectId: input.subjectId,
        requestDigest: input.requestDigest,
        status: 'in_progress',
        expiresAt,
      });
      const recordId = inserted.identifiers[0]?.id as string | undefined;
      if (!recordId) {
        throw new AppError(ErrorCode.INTERNAL_ERROR, 'Could not record the idempotency key.');
      }
      return { outcome: 'claimed', recordId };
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }
      return this.resolveExisting(input);
    }
  }

  private async resolveExisting(input: {
    key: string;
    endpoint: string;
    subjectId: string;
    requestDigest: string;
  }): Promise<IdempotencyClaim> {
    const repository = this.dataSource.getRepository(IdempotencyRecordEntity);
    const existing = await repository.findOne({
      where: {
        idempotencyKey: input.key,
        endpoint: input.endpoint,
        subjectId: input.subjectId,
      },
    });

    if (!existing) {
      // The row vanished between the insert and this read, which means it
      // expired. Treat the caller as first in.
      return this.claim(input);
    }

    // PLT-014 and BOOK-018: same key, different body is a mistake worth
    // shouting about, not something to silently accept.
    if (existing.requestDigest !== input.requestDigest) {
      throw new AppError(
        ErrorCode.IDEMPOTENCY_KEY_CONFLICT,
        'This Idempotency-Key was already used with a different request body.',
      );
    }

    if (existing.status === 'in_progress') {
      throw new AppError(
        ErrorCode.IDEMPOTENT_REQUEST_IN_PROGRESS,
        'The original request is still being processed. Retry shortly.',
        { retryAfterSeconds: 2 },
      );
    }

    return {
      outcome: 'replay',
      recordId: existing.id,
      replayStatus: existing.responseStatus ?? 200,
      replayBody: existing.responseBody,
    };
  }

  /**
   * Store the response so a later retry with the same key replays it.
   *
   * Written as explicit SQL: the response body is an arbitrary jsonb value and
   * TypeORM's update typing will not take one without a cast. An honest query
   * beats a dishonest type assertion.
   */
  async complete(recordId: string, status: number, body: unknown): Promise<void> {
    await this.dataSource.query(
      `UPDATE idempotency_records
          SET status = 'completed',
              response_status = $2,
              response_body = $3::jsonb,
              completed_at = $4
        WHERE id = $1`,
      [recordId, status, JSON.stringify(body ?? null), this.clock.now()],
    );
  }

  /**
   * Release a claim whose request failed, so the caller can retry with the
   * same key. A failure is not a result worth replaying.
   */
  async release(recordId: string): Promise<void> {
    await this.dataSource
      .getRepository(IdempotencyRecordEntity)
      .delete({ id: recordId, status: 'in_progress' });
  }

  /** Housekeeping. Called by the retention job. */
  async purgeExpired(): Promise<number> {
    const result = await this.dataSource
      .getRepository(IdempotencyRecordEntity)
      .createQueryBuilder()
      .delete()
      .where('expires_at < :now', { now: this.clock.now() })
      .execute();
    return result.affected ?? 0;
  }
}

/**
 * Standalone so it can be unit tested without a database. Two requests that
 * differ only in key order are the same request and must produce the same
 * digest, or an honest retry would be rejected as a conflict.
 */
export function canonicalDigest(body: unknown): string {
  return createHash('sha256').update(canonicalise(body)).digest('hex');
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof QueryFailedError &&
    (error.driverError as { code?: string } | undefined)?.code === '23505'
  );
}

/** Stable JSON: object keys sorted, arrays left in order. */
function canonicalise(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalise).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalise(item)}`);
  return `{${entries.join(',')}}`;
}
