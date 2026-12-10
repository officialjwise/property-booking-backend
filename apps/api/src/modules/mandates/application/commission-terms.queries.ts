import { Injectable } from '@nestjs/common';
import type { CommissionBasis } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { OrganizationScope } from '@/modules/authorization/public';
import { inForceAt } from '../domain/mandates';
import { MandateTables } from '../infrastructure/mandate-tables';

/** What a mandate's receiving organization earns, as one version of the mandate states it. */
export interface MandateCommission {
  readonly mandateId: string;
  readonly version: number;
  readonly grantingOrganizationId: string;
  readonly receivingOrganizationId: string;
  readonly basis: CommissionBasis;
  readonly rateBasisPoints: number | null;
  /** Minor units, set only for a fixed amount. */
  readonly amountMinor: number | null;
  readonly currency: string | null;
}

/**
 * The commission a mandate carried at an instant (ORG-023, PAY-038). Read
 * from the version in force then, whatever the mandate's status now: a
 * revoked mandate still settles what was sold under it.
 */
@Injectable()
export class MandateCommissionQueries {
  async inForceAt(
    manager: EntityManager,
    mandateId: string,
    organizationId: string,
    at: Date,
  ): Promise<MandateCommission | null> {
    const versions = await MandateTables.versions.find(
      manager,
      OrganizationScope.forSystem('event-reaction', [organizationId]),
      { where: { mandateId }, take: 500 },
    );
    const terms = inForceAt(versions, at);
    if (!terms) {
      return null;
    }
    return {
      mandateId,
      version: terms.version,
      grantingOrganizationId: terms.grantingOrganizationId,
      receivingOrganizationId: terms.receivingOrganizationId,
      basis: terms.commissionBasis,
      rateBasisPoints: terms.commissionRateBasisPoints,
      amountMinor:
        terms.commissionAmountMinor === null ? null : Number(terms.commissionAmountMinor),
      currency: terms.commissionCurrency,
    };
  }
}
