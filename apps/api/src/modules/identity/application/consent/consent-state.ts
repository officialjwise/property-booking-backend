import type { RecordedConsentPurpose } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { ConsentRecordEntity } from '../../infrastructure/entities/consent-record.entity';

/**
 * Each purpose's latest decision for a person. Latest by insertion order,
 * never by timestamp: two decisions can share a millisecond, but never a
 * sequence number.
 */
export async function latestDecisions(
  manager: EntityManager,
  userId: string,
): Promise<ReadonlyMap<RecordedConsentPurpose, ConsentRecordEntity>> {
  const rows = await manager
    .getRepository(ConsentRecordEntity)
    .createQueryBuilder('record')
    .distinctOn(['record.purpose'])
    .where('record.userId = :userId', { userId })
    .orderBy('record.purpose')
    .addOrderBy('record.sequence', 'DESC')
    .getMany();
  return new Map(rows.map((row) => [row.purpose, row]));
}
