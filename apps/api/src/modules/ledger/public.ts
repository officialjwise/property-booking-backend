/**
 * The ledger module's public surface. A module that moves money posts
 * through `Ledger`, in its own transaction, with lines built from the
 * account helpers here; it reads figures back through `LedgerQueries`.
 * Splitting an amount goes through `allocateByWeights` or
 * `splitByBasisPoints`, which never lose a minor unit.
 */
export { LedgerModule } from './ledger.module';
export { Ledger, toAccountRef, type PostingResult } from './application/ledger';
export {
  LedgerQueries,
  bookingFigures,
  type BookingFigures,
  type PostingDetail,
} from './application/ledger-queries';
export { FinanceAlerts, type AlertDraft } from './application/finance-alerts';
export { financeAlertsWaiting } from './application/finance-alerts-waiting';
export { TrialBalanceJob } from './application/trial-balance.job';
export { allocateByWeights, splitByBasisPoints, BASIS_POINTS } from './domain/allocation';
export {
  credit,
  debit,
  platformAccount,
  receivableAccount,
  supplierAccount,
  type AccountRef,
  type LineDraft,
  type PostingDraft,
} from './domain/posting';
// Exported as values: the data source registry needs the constructors.
export { LEDGER_ENTITIES } from './infrastructure/ledger.entities';
