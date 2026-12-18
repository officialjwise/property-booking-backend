import { Inject, Injectable } from '@nestjs/common';
import {
  AuditAction,
  ConsentDecision,
  type ConsentCaptureMechanism,
  type RecordedConsentPurpose,
} from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { getCorrelationId } from '@/common/correlation/request-context';
import { AuditService } from '@/modules/audit/public';
import { LAWFUL_BASIS_BY_PURPOSE } from '../../domain/account';
import { ConsentRecordEntity } from '../../infrastructure/entities/consent-record.entity';

export interface ConsentEntry {
  readonly userId: string;
  /** A retired purpose only ever as a withdrawal; the database refuses a grant. */
  readonly purpose: RecordedConsentPurpose;
  readonly decision: ConsentDecision;
  readonly noticeVersion: string;
  readonly captureMechanism: ConsentCaptureMechanism;
}

/**
 * Appends consent decisions. ACC-032 to ACC-034.
 *
 * The only writer of `consent_records`. It inserts and never updates: the
 * table's trigger refuses anything else, so a withdrawal can only ever be a
 * new row beside the grant it withdraws. Every decision is audited in the
 * same transaction.
 */
@Injectable()
export class ConsentLedger {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly audit: AuditService,
  ) {}

  async append(manager: EntityManager, entry: ConsentEntry): Promise<ConsentRecordEntity> {
    const record = manager.getRepository(ConsentRecordEntity).create({
      userId: entry.userId,
      purpose: entry.purpose,
      decision: entry.decision,
      lawfulBasis: LAWFUL_BASIS_BY_PURPOSE[entry.purpose],
      noticeVersion: entry.noticeVersion,
      captureMechanism: entry.captureMechanism,
      recordedAt: this.clock.now(),
      correlationId: getCorrelationId(),
    });
    const saved = await manager.getRepository(ConsentRecordEntity).save(record);

    await this.audit.record(
      {
        action:
          entry.decision === ConsentDecision.Granted
            ? AuditAction.ConsentGranted
            : AuditAction.ConsentWithdrawn,
        actorType: 'user',
        actorId: entry.userId,
        targetType: 'consent_record',
        targetId: saved.id,
        metadata: {
          purpose: entry.purpose,
          noticeVersion: entry.noticeVersion,
          lawfulBasis: saved.lawfulBasis,
        },
      },
      manager,
    );
    return saved;
  }
}
