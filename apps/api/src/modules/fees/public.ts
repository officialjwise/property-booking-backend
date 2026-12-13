/**
 * The fees module's public surface: the fee schedule. Invoices, payments
 * and periods are its own; the publish gate will read the periods through
 * here in phase 7 slice 5.
 */
export { FeesModule } from './fees.module';
export { FeeSchedule } from './application/fee-schedule.use-cases';
// Exported as values: the data source registry needs the constructors.
export { FEE_ENTITIES } from './infrastructure/fee.entities';
