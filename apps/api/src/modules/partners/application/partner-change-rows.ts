import { Injectable } from '@nestjs/common';
import type { PartnerFeedChangeKind } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';

export interface ChangeRow {
  /** The bigserial, as text: no position passes through a float. */
  readonly sequence: string;
  readonly listingId: string;
  readonly change: PartnerFeedChangeKind;
}

/**
 * A partner's changes, and nothing else. Every read names the partner the
 * request was authenticated as, so no read of the feed spans two partners
 * (INV-E2).
 */
@Injectable()
export class PartnerChangeRows {
  after(
    manager: EntityManager,
    partnerId: string,
    afterSequence: string,
    take: number,
  ): Promise<ChangeRow[]> {
    return manager.query<ChangeRow[]>(
      `SELECT sequence::text AS sequence, listing_id AS "listingId", change
         FROM partner_feed_changes
        WHERE partner_id = $1 AND sequence > $2::bigint
        ORDER BY sequence
        LIMIT $3`,
      [partnerId, afterSequence, take],
    );
  }

  async append(
    manager: EntityManager,
    partnerId: string,
    listingId: string,
    change: PartnerFeedChangeKind,
    at: Date,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO partner_feed_changes (partner_id, listing_id, change, recorded_at)
       VALUES ($1, $2, $3, $4)`,
      [partnerId, listingId, change, at],
    );
  }
}
