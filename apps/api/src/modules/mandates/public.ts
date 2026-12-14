/**
 * The mandates module's public surface: authority over property, and the
 * events later phases react to. Phase 3's publish gate calls
 * `EligibilityQueries.forPublishing`; phase 5's viewing assignment calls
 * `forViewingAssignment`; phase 3's catalogue withdraws listings on
 * `MandateEvent.Revoked` and `MandateEvent.Expired`.
 */
export { MandatesModule } from './mandates.module';
export {
  AuthorityQueries,
  EligibilityQueries,
  type Authority,
  type AuthorityQuestion,
  type Eligibility,
  type OrganizationConditions,
} from './application/authority.queries';
export {
  MANDATE_AGGREGATE,
  MandateEvent,
  type MandateEndedPayload,
} from './application/mandate-events';
export {
  MandateCommissionQueries,
  type MandateCommission,
} from './application/commission-terms.queries';
export { MANDATE_EXPIRY_INTERVAL_MS } from './application/mandate-jobs';
export {
  confersAuthority,
  conflictsOf,
  coveragesConflict,
  inForceAt,
  type Coverage,
  type MandateState,
} from './domain/mandates';
// Exported as values: the data source registry needs the constructors.
export { MANDATES_ENTITIES } from './infrastructure/mandate.entities';
