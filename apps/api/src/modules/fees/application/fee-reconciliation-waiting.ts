import type { EntityManager } from 'typeorm';
import type { WaitingFigures } from '@/common/database/figures';

/** The reconciliation items finance has not resolved, for the staff overview (PAY-052, ADM-008). */
export async function feeReconciliationWaiting(manager: EntityManager): Promise<WaitingFigures> {
  const [row] = await manager.query<WaitingFigures[]>(
    `SELECT count(*)::int AS waiting, min(i.found_at) AS "oldestAt"
       FROM fee_reconciliation_items i
       LEFT JOIN fee_reconciliation_resolutions r ON r.item_id = i.id
      WHERE i.outcome <> 'matched' AND r.id IS NULL`,
  );
  return row ?? { waiting: 0, oldestAt: null };
}
