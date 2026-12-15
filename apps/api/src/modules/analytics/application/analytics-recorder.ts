import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, QueryFailedError, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { OrganizationScope } from '@/modules/authorization/public';
import { OutboxHandlerRegistry, type OutboxEventEntity } from '@/modules/outbox/public';
import {
  TAXONOMY,
  derive,
  type DerivedEvent,
  type TaxonomyEntry,
} from '../domain/analytics-taxonomy';
import { AnalyticsTables } from '../infrastructure/analytics-tables';

/**
 * ANL-002, ANL-003, ANL-006: records an analytics event for each domain
 * event of the taxonomy the outbox delivers, and for nothing else.
 *
 * A domain event is written in the transaction that made the change, so
 * one that rolled back never reaches here: analytics cannot record what
 * the database did not commit. Each event's id is derived from the fact it
 * records, so a redelivery, or the same fact announced twice, records
 * nothing new: the read before the insert finds it, and a race past the
 * read is refused by the primary key and ends here as recorded already. A
 * payload missing a declared property throws, and the outbox retries it,
 * then holds it as dead: an event is never recorded in part.
 */
@Injectable()
export class AnalyticsRecorder implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly registry: OutboxHandlerRegistry,
  ) {}

  onModuleInit(): void {
    for (const entry of TAXONOMY) {
      this.registry.register(entry.trigger, (event) => this.record(entry, event));
    }
  }

  async record(entry: TaxonomyEntry, event: OutboxEventEntity): Promise<void> {
    const derived = derive(entry, { id: event.id, payload: event.payload });
    try {
      await this.dataSource.transaction((manager) => this.insert(manager, derived, event));
    } catch (error) {
      if (recordedAlready(error)) {
        return;
      }
      throw error;
    }
  }

  private async insert(
    manager: EntityManager,
    derived: DerivedEvent,
    event: OutboxEventEntity,
  ): Promise<void> {
    // The organization the event is about, from the committed event: the
    // row is written in its scope and no other.
    const scope = OrganizationScope.forSystem('event-reaction', [derived.organizationId]);
    if ((await AnalyticsTables.events.findOne(manager, scope, { id: derived.id })) !== null) {
      return;
    }
    const now = this.clock.now();
    await AnalyticsTables.events.insertMany(manager, scope, [
      {
        id: derived.id,
        name: derived.name,
        version: derived.version,
        occurredAt: derived.occurredAt,
        recordedAt: now,
        sourceEventId: event.id,
        correlationId: event.correlationId,
        subjectKind: derived.subject.kind,
        subjectPseudonym:
          derived.subject.kind === 'user'
            ? await pseudonymOf(manager, derived.subject.userId, now)
            : null,
        organizationId: derived.organizationId,
        properties: derived.properties,
      },
    ]);
  }
}

/**
 * ANL-003: a person's analytics pseudonym, random, made the first time
 * they are seen. Only `analytics_subjects` links it to the account.
 */
async function pseudonymOf(manager: EntityManager, userId: string, now: Date): Promise<string> {
  await manager.query(
    `INSERT INTO analytics_subjects (user_id, pseudonym, created_at) VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO NOTHING`,
    [userId, randomUUID(), now],
  );
  const [row] = await manager.query<Array<{ pseudonym: string }>>(
    `SELECT pseudonym FROM analytics_subjects WHERE user_id = $1`,
    [userId],
  );
  return row!.pseudonym;
}

/** The same fact recorded by a delivery that raced this one: ANL-006 holds by the key. */
function recordedAlready(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) {
    return false;
  }
  const driverError = error.driverError as { code?: string; constraint?: string } | undefined;
  return driverError?.code === '23505' && driverError.constraint === 'analytics_events_pkey';
}
