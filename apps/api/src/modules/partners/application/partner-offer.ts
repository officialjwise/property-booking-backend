import { Inject, Injectable } from '@nestjs/common';
import type { PartnerFeedListing } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { OrganizationEntitlements } from '@/modules/fees/public';
import { PublishedListingReader } from '@/modules/listings/public';
import { partnerItem } from '../domain/partner-feed-fields';
import type { ScopeFacts } from '../domain/partner-rules';

/**
 * What one partner is offered of one listing now, or null when nothing
 * (PRT-008, PRT-009, PRT-011, INV-E1).
 *
 * - **Published and gate-passing.** The public read decides it, at this
 *   instant: published, its organization active, not taken down, in
 *   standing for its listing fee. So a suspension, a takedown, a withdrawal
 *   or a lapse stops the offer at the next read, before any job runs
 *   (INV-D4).
 * - **Its organization's plan grants feed access** (ADS-020, CR-001). This
 *   is a capability of the organization's plan. It decides only whether the
 *   listing is offered to partners, never whether the listing is visible:
 *   the public read above does not ask it, and nothing here changes a
 *   listing.
 * - **Its intent is in the partner's scope.**
 *
 * The item is built from the public view, already cut to the listing's
 * address policy, through the feed's allowlist and the scope's fields
 * alone. No entity, row or view object is passed on.
 */
@Injectable()
export class PartnerOffer {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly reader: PublishedListingReader,
    private readonly entitlements: OrganizationEntitlements,
  ) {}

  async of(
    manager: EntityManager,
    listingId: string,
    scope: ScopeFacts,
  ): Promise<PartnerFeedListing | null> {
    const listing = await this.reader.read(manager, listingId);
    if (listing === null || !scope.intents.includes(listing.intent)) {
      return null;
    }
    const held = await this.entitlements.of(manager, listing.organizationId, this.clock.now());
    if (!held.entitlements.feedAccess) {
      return null;
    }
    return partnerItem(listing, scope.fields);
  }
}
