import { PlatformFoundation1764600000000 } from './1764600000000-PlatformFoundation';
import { IdentityAccountsAndSessions1796210469806 } from './1796210469806-IdentityAccountsAndSessions';
import { MfaFactorsAndStaffRoles1796216991309 } from './1796216991309-MfaFactorsAndStaffRoles';
import { ConsentOrderAndClosure1796223000000 } from './1796223000000-ConsentOrderAndClosure';
import { OutboxEraseOnDelivery1796230000000 } from './1796230000000-OutboxEraseOnDelivery';
import { OrganizationsAndMemberships1796240000000 } from './1796240000000-OrganizationsAndMemberships';
import { VerificationAndEvidence1796250000000 } from './1796250000000-VerificationAndEvidence';
import { PropertiesMandatesAndTerms1796260000000 } from './1796260000000-PropertiesMandatesAndTerms';
import { Moderation1796270000000 } from './1796270000000-Moderation';
import { PropertyModelAndUnits1796280000000 } from './1796280000000-PropertyModelAndUnits';
import { Listings1796290000000 } from './1796290000000-Listings';
import { Media1796300000000 } from './1796300000000-Media';
import { AddressPrivacy1796310000000 } from './1796310000000-AddressPrivacy';
import { SearchIndex1796320000000 } from './1796320000000-SearchIndex';
import { LeadsAndConversations1796330000000 } from './1796330000000-LeadsAndConversations';
import { Viewings1796340000000 } from './1796340000000-Viewings';
import { LiveTracking1796350000000 } from './1796350000000-LiveTracking';
import { ProfileImages1796360000000 } from './1796360000000-ProfileImages';
import { PropertyImages1796370000000 } from './1796370000000-PropertyImages';
import { RatesAndAvailability1796380000000 } from './1796380000000-RatesAndAvailability';
import { StayBookings1796390000000 } from './1796390000000-StayBookings';
import { Ledger1796400000000 } from './1796400000000-Ledger';

import { PaymentInbox1796410000000 } from './1796410000000-PaymentInbox';
import { RefundLifecycle1796420000000 } from './1796420000000-RefundLifecycle';
import { PayoutBeneficiaries1796430000000 } from './1796430000000-PayoutBeneficiaries';
import { FreeReservations1796450000000 } from './1796450000000-FreeReservations';
import { ListingFees1796460000000 } from './1796460000000-ListingFees';
import { ListingFeePublication1796470000000 } from './1796470000000-ListingFeePublication';
import { ListingFeeBillingCurrency1796480000000 } from './1796480000000-ListingFeeBillingCurrency';
import { ListingFeeDisputes1796490000000 } from './1796490000000-ListingFeeDisputes';
import { ListingFeeInvoiceCover1796500000000 } from './1796500000000-ListingFeeInvoiceCover';
import { ListingFeeJobCursors1796510000000 } from './1796510000000-ListingFeeJobCursors';
import { Storefronts1797000000000 } from './1797000000000-Storefronts';
import { Advertising1797100000000 } from './1797100000000-Advertising';
import { Subscriptions1797200000000 } from './1797200000000-Subscriptions';
import { Partners1797300000000 } from './1797300000000-Partners';
import { ReferralsAndAnalytics1797400000000 } from './1797400000000-ReferralsAndAnalytics';
import { SubscriptionEndingsAndPauses1797500000000 } from './1797500000000-SubscriptionEndingsAndPauses';
import { ListingFeeCollectionPauses1797510000000 } from './1797510000000-ListingFeeCollectionPauses';
import { SubscriptionUpgradesInPlace1797520000000 } from './1797520000000-SubscriptionUpgradesInPlace';
import { SubscriptionUpgradesCarried1797530000000 } from './1797530000000-SubscriptionUpgradesCarried';
import { SubscriptionImmediateUpgrades1797540000000 } from './1797540000000-SubscriptionImmediateUpgrades';
import { BookingConversationsAndShortlist1797550000000 } from './1797550000000-BookingConversationsAndShortlist';
import { StaffDirectories1797560000000 } from './1797560000000-StaffDirectories';
import { UserNotifications1797570000000 } from './1797570000000-UserNotifications';
import { StayOffers1797580000000 } from './1797580000000-StayOffers';
import { RetireSmsConsent1797590000000 } from './1797590000000-RetireSmsConsent';
import { SubscriptionUpgradeChargebacks1797600000000 } from './1797600000000-SubscriptionUpgradeChargebacks';
import { StaffMfaResetsAndTakedownCodes1797610000000 } from './1797610000000-StaffMfaResetsAndTakedownCodes';
import { SupportCasesAndWarnings1797620000000 } from './1797620000000-SupportCasesAndWarnings';
import { SupportImpersonation1797630000000 } from './1797630000000-SupportImpersonation';
import { PlatformSettings1797640000000 } from './1797640000000-PlatformSettings';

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
  ConsentOrderAndClosure1796223000000,
  OutboxEraseOnDelivery1796230000000,
  OrganizationsAndMemberships1796240000000,
  VerificationAndEvidence1796250000000,
  PropertiesMandatesAndTerms1796260000000,
  Moderation1796270000000,
  PropertyModelAndUnits1796280000000,
  Listings1796290000000,
  Media1796300000000,
  AddressPrivacy1796310000000,
  SearchIndex1796320000000,
  LeadsAndConversations1796330000000,
  Viewings1796340000000,
  LiveTracking1796350000000,
  ProfileImages1796360000000,
  PropertyImages1796370000000,
  RatesAndAvailability1796380000000,
  StayBookings1796390000000,
  Ledger1796400000000,
  PaymentInbox1796410000000,
  RefundLifecycle1796420000000,
  PayoutBeneficiaries1796430000000,
  FreeReservations1796450000000,
  ListingFees1796460000000,
  ListingFeePublication1796470000000,
  ListingFeeBillingCurrency1796480000000,
  ListingFeeDisputes1796490000000,
  ListingFeeInvoiceCover1796500000000,
  ListingFeeJobCursors1796510000000,
  Storefronts1797000000000,
  Advertising1797100000000,
  Subscriptions1797200000000,
  Partners1797300000000,
  ReferralsAndAnalytics1797400000000,
  SubscriptionEndingsAndPauses1797500000000,
  ListingFeeCollectionPauses1797510000000,
  SubscriptionUpgradesInPlace1797520000000,
  SubscriptionUpgradesCarried1797530000000,
  SubscriptionImmediateUpgrades1797540000000,
  BookingConversationsAndShortlist1797550000000,
  StaffDirectories1797560000000,
  UserNotifications1797570000000,
  StayOffers1797580000000,
  RetireSmsConsent1797590000000,
  SubscriptionUpgradeChargebacks1797600000000,
  StaffMfaResetsAndTakedownCodes1797610000000,
  SupportCasesAndWarnings1797620000000,
  SupportImpersonation1797630000000,
  PlatformSettings1797640000000,
];
