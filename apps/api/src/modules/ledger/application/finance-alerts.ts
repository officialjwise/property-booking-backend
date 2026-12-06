import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type {
  FinanceAlertKind,
  LedgerDetailValue,
} from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';

export interface AlertDraft {
  readonly kind: FinanceAlertKind;
  readonly subjectType: string;
  readonly subjectId: string;
  /** One alert per condition: the same key raised again changes nothing. */
  readonly dedupeKey: string;
  /** In words finance can act on. Never a credential, a card detail or a payload. */
  readonly summary: string;
  readonly details?: Readonly<Record<string, LedgerDetailValue>>;
}

export interface RaisedAlert {
  readonly id: string;
  /** False when the condition had already raised this alert. */
  readonly raised: boolean;
}

/**
 * Raises what finance must look at (PAY-031, PAY-035, PAY-052). An alert is
 * a row finance works from, and an error line in the log for whoever
 * watches it; raising the same condition twice raises it once.
 */
@Injectable()
export class FinanceAlerts {
  private readonly logger = new Logger(FinanceAlerts.name);

  constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  async raise(manager: EntityManager, alert: AlertDraft): Promise<RaisedAlert> {
    const inserted = await manager.query<Array<{ id: string }>>(
      `INSERT INTO finance_alerts
         (id, kind, subject_type, subject_id, dedupe_key, summary, details, raised_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (dedupe_key) DO NOTHING
       RETURNING id`,
      [
        randomUUID(),
        alert.kind,
        alert.subjectType,
        alert.subjectId,
        alert.dedupeKey,
        alert.summary,
        JSON.stringify(alert.details ?? {}),
        this.clock.now(),
      ],
    );
    const id = inserted[0]?.id;
    if (id !== undefined) {
      this.logger.error(
        `Finance alert ${alert.kind} on ${alert.subjectType} ${alert.subjectId}: ${alert.summary}`,
      );
      return { id, raised: true };
    }
    const existing = await manager.query<Array<{ id: string }>>(
      `SELECT id FROM finance_alerts WHERE dedupe_key = $1`,
      [alert.dedupeKey],
    );
    return { id: existing[0]!.id, raised: false };
  }
}
