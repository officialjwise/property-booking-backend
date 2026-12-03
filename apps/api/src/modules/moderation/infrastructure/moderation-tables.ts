import { TenantScopedRepository } from '@/modules/authorization/public';
import {
  ContentFlagEntity,
  ContentReportEntity,
  ContentTakedownEntity,
  ModerationAppealEntity,
  ModerationDecisionEntity,
} from './moderation.entities';

/** The only handles on this module's tables. ORG-006, ADR-0008. */
export const ModerationTables = {
  flags: new TenantScopedRepository(ContentFlagEntity),
  reports: new TenantScopedRepository(ContentReportEntity),
  decisions: new TenantScopedRepository(ModerationDecisionEntity),
  takedowns: new TenantScopedRepository(ContentTakedownEntity),
  appeals: new TenantScopedRepository(ModerationAppealEntity),
} as const;
