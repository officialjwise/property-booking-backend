import { TenantScopedRepository } from '@/modules/authorization/public';
import { MandateCoverageEntity, MandateEntity, MandateVersionEntity } from './mandate.entities';

/** Both parties of a mandate own its rows. */
const PARTIES = ['grantingOrganizationId', 'receivingOrganizationId'] as const;

/** The only handles on this module's tables. ORG-006, ADR-0008. */
export const MandateTables = {
  mandates: new TenantScopedRepository(MandateEntity, PARTIES),
  versions: new TenantScopedRepository(MandateVersionEntity, PARTIES),
  coverages: new TenantScopedRepository(MandateCoverageEntity, PARTIES),
} as const;
