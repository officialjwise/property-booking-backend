import type { IsoDateTime, Uuid } from './common/branded';

/** Where a supplier's payouts are sent. */
export const PayoutMethod = {
  BankAccount: 'bank_account',
  MobileMoney: 'mobile_money',
} as const;
export type PayoutMethod = (typeof PayoutMethod)[keyof typeof PayoutMethod];

/**
 * `PUT /organizations/{organizationId}/payout-beneficiary`. The account
 * number goes to the payment provider, which keeps it; the platform keeps
 * only its last four digits and the provider's reference (PAY-049).
 */
export interface SetPayoutBeneficiaryRequest {
  readonly method: PayoutMethod;
  /** The name the account is held in. */
  readonly accountHolder: string;
  /** The bank's or the mobile network's code. */
  readonly institutionCode: string;
  /** Digits only, 6 to 34 of them. Never returned and never stored by the platform. */
  readonly accountNumber: string;
}

export interface PayoutBeneficiaryView {
  readonly organizationId: Uuid;
  /** Counts up with each change. */
  readonly version: number;
  readonly method: PayoutMethod;
  readonly accountHolder: string;
  readonly institutionCode: string;
  /** The account number's last four digits. */
  readonly accountEnding: string;
  readonly createdAt: IsoDateTime;
  /**
   * PAY-049: true until a payout verification, with evidence submitted
   * after these details were set, is approved. Nothing is paid out while
   * it is.
   */
  readonly payoutsSuspended: boolean;
}
