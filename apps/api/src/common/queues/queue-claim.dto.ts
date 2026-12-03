import { ApiProperty } from '@nestjs/swagger';
import type { IsoDateTime, QueueClaimView, Uuid } from '@officialjwise/property-booking-contracts';

/** Who holds a staff queue item, and until when (ADM-007). Shared by every queue. */
export class QueueClaimViewDto implements QueueClaimView {
  @ApiProperty({ format: 'uuid' })
  claimedBy!: Uuid;

  @ApiProperty({ example: '2026-12-02T10:11:00.000Z' })
  claimedUntil!: IsoDateTime;
}
