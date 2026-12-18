/**
 * The leads module's public surface. Viewings are arranged inside a lead's
 * conversation and move the lead along; they reach it only through here.
 */
export { LeadsModule } from './leads.module';
export { LeadDirectory, type LeadFacts } from './application/lead-directory';
// What waits on someone, for a dashboard's badges.
export { LeadCounts } from './application/lead-counts';
export { LeadWorkers, MemberCondition, ineligible } from './application/lead-support';
export { LEAD_AGGREGATE, LeadEvent } from './application/lead-jobs';
// Exported as values: the data source registry needs the constructors.
export { LEADS_ENTITIES } from './infrastructure/lead.entities';
