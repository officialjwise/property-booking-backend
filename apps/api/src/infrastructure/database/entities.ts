import { IdempotencyRecordEntity } from '@/common/idempotency/idempotency-record.entity';
import { ANALYTICS_ENTITIES } from '@/modules/analytics/public';
import { AuditEventEntity } from '@/modules/audit/public';
import { IDENTITY_ENTITIES } from '@/modules/identity/public';
import { LEADS_ENTITIES } from '@/modules/leads/public';
import { LISTINGS_ENTITIES } from '@/modules/listings/public';
import { MANDATES_ENTITIES } from '@/modules/mandates/public';
import { MEDIA_ENTITIES } from '@/modules/media/public';
import { MODERATION_ENTITIES } from '@/modules/moderation/public';
import { ORGANIZATIONS_ENTITIES } from '@/modules/organizations/public';
import { NOTIFICATION_ENTITIES } from '@/modules/notifications/public';
import { OutboxEventEntity } from '@/modules/outbox/public';
import { PROPERTIES_ENTITIES } from '@/modules/properties/public';
import { SEARCH_ENTITIES } from '@/modules/search/public';
import { VERIFICATION_ENTITIES } from '@/modules/verification/public';
import { TRACKING_ENTITIES } from '@/modules/tracking/public';
import { RATES_ENTITIES } from '@/modules/rates/public';
import { BOOKINGS_ENTITIES } from '@/modules/bookings/public';
import { LEDGER_ENTITIES } from '@/modules/ledger/public';
import { PAYOUT_ENTITIES } from '@/modules/payouts/public';
import { FEE_ENTITIES } from '@/modules/fees/public';
import { VIEWINGS_ENTITIES } from '@/modules/viewings/public';
import { STOREFRONTS_ENTITIES } from '@/modules/storefronts/public';
import { ADVERTISING_ENTITIES } from '@/modules/advertising/public';
import { PARTNER_ENTITIES } from '@/modules/partners/public';
import { SETTINGS_ENTITIES } from '@/modules/settings/public';
import { SUPPORT_ENTITIES } from '@/modules/support/public';

/**
 * Explicit entity registration.
 *
 * A glob such as `dist/**\/*.entity.js` works until the day a build output
 * layout changes and an entity silently disappears from the metadata, which
 * then fails at runtime rather than at compile time. Listing them costs one
 * line per entity and fails loudly when a file moves.
 */
export const ENTITIES = [
  AuditEventEntity,
  OutboxEventEntity,
  IdempotencyRecordEntity,
  ...IDENTITY_ENTITIES,
  ...SUPPORT_ENTITIES,
  ...SETTINGS_ENTITIES,
  ...ORGANIZATIONS_ENTITIES,
  ...VERIFICATION_ENTITIES,
  ...PROPERTIES_ENTITIES,
  ...MANDATES_ENTITIES,
  ...MODERATION_ENTITIES,
  ...LISTINGS_ENTITIES,
  ...MEDIA_ENTITIES,
  ...SEARCH_ENTITIES,
  ...LEADS_ENTITIES,
  ...VIEWINGS_ENTITIES,
  ...TRACKING_ENTITIES,
  ...RATES_ENTITIES,
  ...BOOKINGS_ENTITIES,
  ...LEDGER_ENTITIES,
  ...PAYOUT_ENTITIES,
  ...FEE_ENTITIES,
  ...STOREFRONTS_ENTITIES,
  ...ADVERTISING_ENTITIES,
  ...PARTNER_ENTITIES,
  ...ANALYTICS_ENTITIES,
  ...NOTIFICATION_ENTITIES,
];
