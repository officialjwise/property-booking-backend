import { ConsentPurpose } from '@officialjwise/property-booking-contracts';
import type { AppConfig } from '@/config/app-config';
import type { AccountConsentPurpose } from '../../domain/account';

/** The notice version in force for a purpose: the one a decision must name (ACC-004). */
export function currentNoticeVersion(
  legal: AppConfig['legal'],
  purpose: AccountConsentPurpose,
): string {
  switch (purpose) {
    case ConsentPurpose.TermsOfService:
      return legal.termsOfServiceVersion;
    case ConsentPurpose.PrivacyNotice:
      return legal.privacyNoticeVersion;
    default:
      return legal.marketingNoticeVersion;
  }
}
