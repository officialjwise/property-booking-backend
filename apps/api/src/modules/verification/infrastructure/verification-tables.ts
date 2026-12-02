import { TenantScopedRepository } from '@/modules/authorization/public';
import {
  VerificationCaseEntity,
  VerificationDecisionEntity,
  VerificationEvidenceEntity,
  VerificationPrecheckEntity,
  VerificationTransitionEntity,
} from './verification.entities';

/** The only handles on this module's organization-owned tables. ORG-006, ADR-0008. */
export const VerificationTables = {
  cases: new TenantScopedRepository(VerificationCaseEntity),
  transitions: new TenantScopedRepository(VerificationTransitionEntity),
  decisions: new TenantScopedRepository(VerificationDecisionEntity),
  evidence: new TenantScopedRepository(VerificationEvidenceEntity),
  prechecks: new TenantScopedRepository(VerificationPrecheckEntity),
} as const;
