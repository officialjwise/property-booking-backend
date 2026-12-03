import { TenantScopedRepository } from '@/modules/authorization/public';
import { TrackingConsentEntity, TrackingSessionEntity } from './tracking.entities';

/**
 * The scoped handles on the organization-owned tracking tables (ADR-0008).
 * Samples and the access log carry no organization column: they are reached
 * only through a session already authorized, by `TrackingSamples` and
 * `TrackingAccessLog`, and never by a query of their own.
 */
export const TrackingTables = {
  sessions: new TenantScopedRepository(TrackingSessionEntity),
  consents: new TenantScopedRepository(TrackingConsentEntity),
} as const;
