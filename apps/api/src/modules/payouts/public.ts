/**
 * The payouts module's public surface: whether an organization's payout
 * details are in place and verified.
 */
export { PayoutsModule } from './payouts.module';
export { PayoutBeneficiaries, type BeneficiaryStanding } from './application/beneficiaries';
// Exported as values: the data source registry needs the constructors.
export { PAYOUT_ENTITIES } from './infrastructure/payout.entities';
