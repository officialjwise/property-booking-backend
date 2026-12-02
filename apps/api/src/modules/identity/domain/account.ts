import {
  ConsentPurpose,
  LawfulBasis,
  UserStatus,
  type LawfulBasis as LawfulBasisValue,
} from '@officialjwise/property-booking-contracts';

/**
 * The account lifecycle. Every transition not listed is refused, and the
 * unit tests walk the full matrix, illegal moves included.
 *
 *   pending_verification ──verify──▶ active ──suspend──▶ suspended
 *            │                         │  ◀──reinstate──     │
 *            └───────────close─────────┴────────close────────┘──▶ closed
 */
const TRANSITIONS: Readonly<Record<UserStatus, readonly UserStatus[]>> = {
  [UserStatus.PendingVerification]: [UserStatus.Active, UserStatus.Closed],
  [UserStatus.Active]: [UserStatus.Suspended, UserStatus.Closed],
  [UserStatus.Suspended]: [UserStatus.Active, UserStatus.Closed],
  [UserStatus.Closed]: [],
};

export function canTransition(from: UserStatus, to: UserStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/**
 * ACC-032 and ACC-033. Each purpose rests on one lawful basis. Accepting the
 * terms is a contract; acknowledging the privacy notice discharges a legal
 * duty to inform; marketing and location sharing are consent and nothing
 * else, which is what makes them withdrawable on their own.
 */
export const LAWFUL_BASIS_BY_PURPOSE: Readonly<Record<ConsentPurpose, LawfulBasisValue>> = {
  [ConsentPurpose.TermsOfService]: LawfulBasis.Contract,
  [ConsentPurpose.PrivacyNotice]: LawfulBasis.LegalObligation,
  [ConsentPurpose.MarketingEmail]: LawfulBasis.Consent,
  [ConsentPurpose.MarketingSms]: LawfulBasis.Consent,
  [ConsentPurpose.LocationSharing]: LawfulBasis.Consent,
};

export const DEFAULT_LOCALE = 'en-GH';

/**
 * The purposes decided on the account itself. Location sharing is agreed per
 * viewing and ends with it (INV-C), so it is never an account-wide setting.
 */
export const ACCOUNT_CONSENT_PURPOSES = [
  ConsentPurpose.TermsOfService,
  ConsentPurpose.PrivacyNotice,
  ConsentPurpose.MarketingEmail,
  ConsentPurpose.MarketingSms,
] as const;
export type AccountConsentPurpose = (typeof ACCOUNT_CONSENT_PURPOSES)[number];

export function isAccountConsentPurpose(purpose: ConsentPurpose): purpose is AccountConsentPurpose {
  return (ACCOUNT_CONSENT_PURPOSES as readonly ConsentPurpose[]).includes(purpose);
}

/**
 * ACC-033. Only what rests on consent can be withdrawn on its own. The terms
 * are a contract and the privacy notice a duty to inform: both end only with
 * the account, so withdrawing marketing never touches the service.
 */
export function isWithdrawable(purpose: ConsentPurpose): boolean {
  return LAWFUL_BASIS_BY_PURPOSE[purpose] === LawfulBasis.Consent;
}
