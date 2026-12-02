import { PlatformFoundation1764600000000 } from './1764600000000-PlatformFoundation';
import { IdentityAccountsAndSessions1796210469806 } from './1796210469806-IdentityAccountsAndSessions';
import { MfaFactorsAndStaffRoles1796216991309 } from './1796216991309-MfaFactorsAndStaffRoles';

/**
 * Migrations run in the order listed. Each filename is prefixed with its
 * timestamp so the order is also obvious on disk.
 *
 * A migration that has been applied anywhere other than a developer's own
 * machine is never edited. Write another one.
 */
export const MIGRATIONS = [
  PlatformFoundation1764600000000,
  IdentityAccountsAndSessions1796210469806,
  MfaFactorsAndStaffRoles1796216991309,
];
