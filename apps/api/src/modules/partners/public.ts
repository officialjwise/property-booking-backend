/**
 * The partners module's public surface: the module, the guard that keeps a
 * partner key on the partner surface, and the sync job, for the tests that
 * run it. Nothing else reaches a partner's records.
 */
export { PartnersModule } from './partners.module';
export { PartnerSurfaceGuard } from './api/partner-surface.guard';
export { PartnerFeedSyncJob } from './application/partner-feed-sync';
// Exported as values: the data source registry needs the constructors.
export { PARTNER_ENTITIES } from './infrastructure/partner.entities';
