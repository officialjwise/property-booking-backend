import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import { getContext } from '@/common/correlation/request-context';
import { AuditEventEntity, type AuditActorType } from '../infrastructure/audit-event.entity';

export interface RecordAuditInput {
  /** A value from the `AuditAction` contract enum. */
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly actorType?: AuditActorType;
  readonly actorId?: string | null;
  readonly actorRole?: string | null;
  readonly organizationId?: string | null;
  readonly reason?: string | null;
  readonly sourceIp?: string | null;
  /** References only. No documents, tokens, bodies or coordinates. */
  readonly metadata?: Record<string, unknown>;
}

/**
 * Writes the audit trail.
 *
 * Always pass the caller's `EntityManager` when there is one: an audit entry
 * that survives a rolled-back change describes something that did not happen,
 * and an audit entry lost when the change committed is worse.
 */
@Injectable()
export class AuditService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async record(input: RecordAuditInput, manager?: EntityManager): Promise<void> {
    const context = getContext();
    const repository = (manager ?? this.dataSource.manager).getRepository(AuditEventEntity);

    // `save` rather than `insert`: TypeORM's insert typing does not accept an
    // open `Record<string, unknown>` for a jsonb column, and the alternative
    // is a cast at the one place that should stay honest.
    const event = repository.create({
      action: input.action,
      // ADM-025: whatever is done while viewing the site as someone is
      // support's doing, never the user's.
      actorType:
        input.actorType ??
        (context?.impersonatorId ? 'support' : context?.userId ? 'user' : 'system'),
      actorId: input.actorId ?? context?.impersonatorId ?? context?.userId ?? null,
      actorRole: input.actorRole ?? null,
      organizationId: input.organizationId ?? context?.organizationId ?? null,
      impersonatorId: context?.impersonatorId ?? null,
      targetType: input.targetType,
      targetId: input.targetId,
      reason: input.reason ?? null,
      correlationId: context?.correlationId ?? 'no-correlation-id',
      sourceIp: input.sourceIp ?? context?.sourceIp ?? null,
      metadata: input.metadata ?? {},
    });

    await repository.save(event);
  }
}
