import { PlatformRole } from '@officialjwise/property-booking-contracts';
import { firstDenial, type Decision } from '../decision';
import type { AreaPolicies } from '../policy';
import type { UserSubject } from '../subject';
import { holdsRole, isNotImpersonated } from './rules';

type FinanceAction =
  'ledger.read' | 'ledger.adjust' | 'finance_alert.read' | 'finance_alert.acknowledge';

/** Staff who keep the platform's books. */
const FINANCE = [PlatformRole.Administrator, PlatformRole.FinanceOperator];

/** Finance staff acting as themselves: an entry in the books is never made through someone else's session. */
function inPerson(subject: UserSubject): Decision {
  return firstDenial(
    () => holdsRole(subject, FINANCE),
    () => isNotImpersonated(subject),
  );
}

/**
 * PAY-024 to PAY-031: who reads the platform's ledger and its alerts, and
 * who may make an entry of their own in it. A reversal or a conversion also
 * needs a fresh re-authentication (`STEP_UP_ACTIONS`).
 */
export const FINANCE_POLICIES: AreaPolicies<FinanceAction> = {
  'ledger.read': (subject) => holdsRole(subject, FINANCE),
  'ledger.adjust': (subject) => inPerson(subject),
  'finance_alert.read': (subject) => holdsRole(subject, FINANCE),
  'finance_alert.acknowledge': (subject) => inPerson(subject),
};
