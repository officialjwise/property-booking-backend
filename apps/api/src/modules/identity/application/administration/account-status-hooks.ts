import { Injectable } from '@nestjs/common';
import type { UserStatus } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';

/** An account's status, just changed, inside the changing transaction. */
export interface ChangedAccountStatus {
  readonly userId: string;
  readonly from: UserStatus;
  readonly to: UserStatus;
}

export type AccountStatusHook = (
  manager: EntityManager,
  change: ChangedAccountStatus,
) => Promise<void>;

/**
 * Lets a module that must stop at once when an account is suspended act in
 * the same transaction as the suspension, so the two commit together: live
 * tracking ends every session the account shares or watches (TRK-022,
 * INV-C5). A hook that throws rolls the suspension back.
 */
@Injectable()
export class AccountStatusHooks {
  private readonly hooks: AccountStatusHook[] = [];

  onStatusChange(hook: AccountStatusHook): void {
    this.hooks.push(hook);
  }

  async changed(manager: EntityManager, change: ChangedAccountStatus): Promise<void> {
    for (const hook of this.hooks) {
      await hook(manager, change);
    }
  }
}
