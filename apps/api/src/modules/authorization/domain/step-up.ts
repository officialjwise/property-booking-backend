import type { Action } from './actions';
import type { UserSubject } from './subject';

/**
 * How long a re-authentication stays fresh. Short, because the operations
 * behind it are the ones an attacker holding a stolen session most wants.
 * A sign-in counts as a re-authentication: nobody is asked to prove twice in
 * a row who they are.
 */
export const STEP_UP_WINDOW_SECONDS = 300;

/**
 * The operations that need a fresh re-authentication. ACC-029 names changing
 * a credential or a factor, exporting personal data, adding a payout
 * beneficiary and approving a disbursement; OWASP ASVS 3.3.4 adds ending one
 * of your other sessions, so that a stolen session cannot sign its owner out
 * everywhere else; granting or revoking a staff role is a privilege change of
 * the same weight; closing the account is the most final change of all.
 * Phase 7 adds a person's own entry in the ledger, a reversal or a
 * conversion (PAY-026, PAY-029), and changing where payouts go (PAY-049);
 * approving a payout joins with payouts. Listing fees add setting a fee
 * (FEE-001): it decides what every organization is invoiced. A staff reset
 * of someone's two-step verification (ACC-030) is a way into their account,
 * so asking for one and completing one both need it. So does viewing the
 * site as a user (ADM-025). Changing a platform setting, and applying someone
 * else's change (ADM-028, ADM-032), move a rule every customer lives under.
 */
export const STEP_UP_ACTIONS: ReadonlySet<Action> = new Set<Action>([
  'credential.change',
  'session.revoke',
  'personal_data.export',
  'mfa.enrol',
  'mfa.activate',
  'mfa.remove',
  'mfa.recovery_codes.regenerate',
  'platform_role.grant',
  'platform_role.revoke',
  'mfa_reset.request',
  'mfa_reset.approve',
  'impersonation.start',
  'setting.change',
  'setting_change.approve',
  'account.close',
  'ledger.adjust',
  'payout_beneficiary.set',
  'listing_fee.set',
  'subscription_plan.manage',
  'partner.manage',
]);

function lastProofMs(subject: UserSubject): number {
  return Math.max(
    subject.authentication.authenticatedAt.getTime(),
    subject.authentication.stepUpAt?.getTime() ?? Number.NEGATIVE_INFINITY,
  );
}

export function stepUpValidUntil(subject: UserSubject): Date {
  return new Date(lastProofMs(subject) + STEP_UP_WINDOW_SECONDS * 1_000);
}

export function isStepUpFresh(subject: UserSubject, now: Date): boolean {
  return now.getTime() <= stepUpValidUntil(subject).getTime();
}
