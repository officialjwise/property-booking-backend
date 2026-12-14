/**
 * The advertising module's public surface. Search serves the promoted slots
 * through `AdDelivery`: which campaigns may deliver, and counting what they
 * delivered. Nothing else reaches a campaign.
 */
export { AdvertisingModule } from './advertising.module';
export {
  AdDelivery,
  CANDIDATE_POOL,
  type DeliveryCandidate,
  type ServedPromotion,
} from './application/ad-delivery';
export { AdvertisingBillingJob } from './application/ad-billing';
export type { Viewer } from './domain/advertising-rules';
// Exported as values: the data source registry needs the constructors.
export { ADVERTISING_ENTITIES } from './infrastructure/advertising.entities';
