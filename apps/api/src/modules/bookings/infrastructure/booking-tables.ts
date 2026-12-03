import { TenantScopedRepository } from '@/modules/authorization/public';
import { BookingEntity } from './booking.entities';

/**
 * The only handle on this module's organization-owned table. A booking
 * belongs to two organizations: the one that sold it and the one whose unit
 * it is, which differ when an agency sells under a mandate. ORG-006,
 * ADR-0008. Quotes, holds, allocations and payment rows carry no
 * organization; they are reached through a booking or a guest.
 */
export const BookingTables = {
  bookings: new TenantScopedRepository(BookingEntity, ['organizationId', 'hostOrganizationId']),
} as const;
