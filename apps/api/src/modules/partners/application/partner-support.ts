import { createHash } from 'node:crypto';
import type { PartnerFeedListing } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { normalisedScope, type ScopeFacts } from '../domain/partner-rules';
import { PartnerScopeEntity } from '../infrastructure/partner.entities';

/** The resource every partner administration action is decided on. */
export const PLATFORM_SETTING = { type: 'platform_setting' } as const;

/** The scope in force: the highest version approved, or null while none is (PRT-005). */
export async function currentScope(
  manager: EntityManager,
  partnerId: string,
): Promise<PartnerScopeEntity | null> {
  return manager
    .getRepository(PartnerScopeEntity)
    .findOne({ where: { partnerId }, order: { version: 'DESC' } });
}

/** The scope's facts, empty when none is approved. */
export function scopeFacts(scope: PartnerScopeEntity | null): ScopeFacts | null {
  return scope ? normalisedScope(scope.fields, scope.intents) : null;
}

/**
 * The digest a feed item is compared by. Items are built in the
 * catalogue's order, field by field, so the same listing gives the same
 * text, and so the same digest, every time.
 */
export function itemDigest(item: PartnerFeedListing): string {
  return createHash('sha256').update(JSON.stringify(item), 'utf8').digest('hex');
}

/** The routes of the partner surface, as the access log records them. */
export const PARTNER_ROUTES = {
  listingChanges: '/api/v1/partner/listing-changes',
  profile: '/api/v1/partner/profile',
  referralReport: '/api/v1/partner/referral-report',
} as const;
