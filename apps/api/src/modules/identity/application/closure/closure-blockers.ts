import { Injectable, type OnModuleInit } from '@nestjs/common';
import { AccountClosureBlocker } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { Contributions } from '@/common/extension/contributions';
import { platformRolesOf } from '../shared/current-standing';

/**
 * One module's answer to "can this account be closed now?". It runs inside
 * the closure's transaction, after the account is locked, so it sees the
 * account as it will be closed. An empty list means nothing of this module's
 * stands in the way.
 */
export type AccountClosureCheck = (
  manager: EntityManager,
  userId: string,
) => Promise<readonly AccountClosureBlocker[]>;

/** How each reason reads to the person. */
const REASONS: Readonly<Record<AccountClosureBlocker, string>> = {
  active_booking: 'a booking is still active',
  open_payment: 'a payment is still being processed',
  open_dispute: 'a dispute is still open',
  staff_role: 'it holds a staff role, which an administrator must remove first',
};

export function describeBlockers(blockers: readonly AccountClosureBlocker[]): string {
  return `This account cannot be closed yet: ${blockers.map((blocker) => REASONS[blocker]).join('; ')}.`;
}

/**
 * What can stop an account being closed. ACC-037.
 *
 * Bookings, payments and disputes belong to other modules, which contribute
 * their checks here from their own `onModuleInit`. Identity depends on this
 * contract, never on those modules: no import cycle, and each new module adds
 * its reason without touching closure.
 */
@Injectable()
export class AccountClosureBlockerRegistry {
  private readonly checks = new Contributions<AccountClosureCheck>();

  /** Returns a function that withdraws the check again. */
  register(check: AccountClosureCheck): () => void {
    return this.checks.register(check);
  }

  /** Every reason, from every module, not just the first. */
  async blockersFor(manager: EntityManager, userId: string): Promise<AccountClosureBlocker[]> {
    const found = new Set<AccountClosureBlocker>();
    // In turn, not in parallel: they share the closure's one connection.
    for (const check of this.checks.all()) {
      for (const blocker of await check(manager, userId)) {
        found.add(blocker);
      }
    }
    return [...found];
  }
}

/**
 * Identity's own reason. A staff account closed by its holder would take a
 * role with it that only administrators may take away, and could remove the
 * last administrator.
 */
@Injectable()
export class StaffRoleClosureCheck implements OnModuleInit {
  constructor(private readonly registry: AccountClosureBlockerRegistry) {}

  onModuleInit(): void {
    this.registry.register(async (manager, userId) =>
      (await platformRolesOf(manager, userId)).length > 0 ? [AccountClosureBlocker.StaffRole] : [],
    );
  }
}
