import type { EntityManager } from 'typeorm';
import { waitingSince, type WaitingFigures } from '@/common/database/figures';
import { FinanceAlertEntity } from '../infrastructure/ledger.entities';

/** The alerts nobody in finance has acknowledged, for the staff overview (ADM-008). */
export function financeAlertsWaiting(manager: EntityManager): Promise<WaitingFigures> {
  return waitingSince(
    manager
      .getRepository(FinanceAlertEntity)
      .createQueryBuilder('alert')
      .where('alert.acknowledgedAt IS NULL'),
    'alert',
    'raisedAt',
  );
}
