/**
 * The rates module's public surface. Bookings price a stay and check it
 * against the calendar here; the snapshot a price produces is the only
 * thing a quote, hold or booking keeps of it (RATE-031).
 */
export { RatesModule } from './rates.module';
export {
  StayUnits,
  stayRefusal,
  type SellableUnit,
  type StayUnit,
} from './application/rate-support';
export {
  MAX_STAY_NIGHTS,
  StayCheck,
  StayPricer,
  checkStayDates,
  policySnapshot,
  type PricedQuote,
  type StayRequest,
} from './application/stay-pricer';
export { StaySearch, type StayCondition, type StayOffer } from './application/stay-search';
export { StayCalendar } from './application/availability.use-cases';
export {
  ROUNDING_RULE,
  addDays,
  daysBetween,
  localDateAt,
  nightsOf,
  percentageOf,
  type LocalDate,
} from './domain/stay-pricing';
export {
  bookingReference,
  refundOutcome,
  type RefundOutcome,
  type RefundTier,
} from './domain/stay-rules';
// The views a price is shown in, reused wherever a quote, hold or booking shows one.
export {
  CancellationTierViewDto,
  IsLocalDate,
  MoneyDto,
  StayNightDto,
  StayPriceLineDto,
  StayPriceSnapshotDto,
} from './api/rates.dto';
// Exported as values: the data source registry needs the constructors.
export { RATES_ENTITIES } from './infrastructure/rate.entities';
