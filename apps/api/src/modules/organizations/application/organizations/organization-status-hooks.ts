import { Injectable } from '@nestjs/common';
import type { OrganizationStatus } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';

/** An organization's status, just changed, inside the changing transaction. */
export interface ChangedOrganizationStatus {
  readonly organizationId: string;
  readonly from: OrganizationStatus;
  readonly to: OrganizationStatus;
}

export type OrganizationStatusHook = (
  manager: EntityManager,
  change: ChangedOrganizationStatus,
) => Promise<void>;

/**
 * Lets a surface that holds copies of an organization's content act in the
 * same transaction as a suspension or closure, so the two commit together:
 * search drops the organization's listings at once (INV-D4, SEA-025).
 * Everything else follows `OrganizationEvent.StatusChanged`. A hook that
 * throws rolls the change back.
 */
@Injectable()
export class OrganizationStatusHooks {
  private readonly hooks: OrganizationStatusHook[] = [];

  onStatusChange(hook: OrganizationStatusHook): void {
    this.hooks.push(hook);
  }

  async changed(manager: EntityManager, change: ChangedOrganizationStatus): Promise<void> {
    for (const hook of this.hooks) {
      await hook(manager, change);
    }
  }
}
