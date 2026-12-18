/**
 * The bookings module's public surface. A channel's booking enters
 * inventory through `ChannelInventoryEntry`, the same allocation a direct
 * hold takes (INV-A7); nothing else outside this module writes a booking.
 */
export { BookingsModule } from './bookings.module';
export { ChannelInventoryEntry, type ChannelStay } from './application/channel-inventory';
export { BookingDirectory, type BookingFacts } from './application/booking-directory';
// How many reservations there are, for the staff overview.
export { StaffBookings } from './application/staff-bookings';
// Reservations by status, for a dashboard's tabs.
export { ReservationCounts } from './application/reservation-counts';
// Exported as values: the data source registry needs the constructors.
export { BOOKINGS_ENTITIES } from './infrastructure/booking.entities';
