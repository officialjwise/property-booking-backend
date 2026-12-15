import { Injectable } from '@nestjs/common';
import { EntitlementName, ErrorCode } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { AppError } from '@/common/errors/app-error';

/** The staff seats an organization holds at an instant. Null: unlimited. */
export type StaffSeatSource = (
  manager: EntityManager,
  organizationId: string,
  at: Date,
) => Promise<number | null>;

/**
 * ADS-020, ORG-027: staff seats are an entitlement a subscription grants.
 * The module that holds subscriptions provides the count, read at every
 * invitation and acceptance, never cached (ADS-021); this module never
 * imports it. Until one is provided, seats are unlimited.
 *
 * A seat is an active member or an open invitation. Fewer seats never
 * remove anyone (ADS-022): they stop a new invitation, and an acceptance,
 * past the count, and say how to restore them.
 */
@Injectable()
export class StaffSeats {
  private source: StaffSeatSource | null = null;

  provide(source: StaffSeatSource): void {
    if (this.source) {
      throw new Error('Staff seats are already provided.');
    }
    this.source = source;
  }

  held(manager: EntityManager, organizationId: string, at: Date): Promise<number | null> {
    return this.source ? this.source(manager, organizationId, at) : Promise.resolve(null);
  }
}

/** The refusal when every seat is taken, naming the route that restores one. */
export function seatsTaken(organizationId: string, held: number, inUse: number): AppError {
  return new AppError(
    ErrorCode.ENTITLEMENT_REQUIRED,
    `Every staff seat the organization holds is taken: ${inUse} in use of ${held}. Nobody was removed. A plan with more seats restores them.`,
    {
      details: [
        {
          field: EntitlementName.StaffSeats,
          rule: 'entitlement',
          message: `${inUse} of ${held} seats in use. To restore: GET /subscription-plans, then POST or PATCH /organizations/${organizationId}/subscription.`,
        },
      ],
    },
  );
}
