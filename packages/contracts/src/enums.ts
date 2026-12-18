/**
 * Domain enumerations.
 *
 * Written as frozen objects with a derived union type rather than TypeScript
 * `enum`, so the values erase cleanly, survive JSON round-trips unchanged and
 * can be iterated. The string values are part of the API contract: renaming one
 * is a breaking change.
 */

/* ----------------------------------------------------------------- accounts */

export const UserStatus = {
  PendingVerification: 'pending_verification',
  Active: 'active',
  Suspended: 'suspended',
  Closed: 'closed',
} as const;
export type UserStatus = (typeof UserStatus)[keyof typeof UserStatus];

export const PlatformRole = {
  Administrator: 'platform_administrator',
  VerificationOfficer: 'verification_officer',
  Moderator: 'moderator',
  FinanceOperator: 'finance_operator',
  SupportAgent: 'support_agent',
  Analyst: 'analyst',
} as const;
export type PlatformRole = (typeof PlatformRole)[keyof typeof PlatformRole];

export const OrganizationRole = {
  Administrator: 'org_administrator',
  Agent: 'org_agent',
  Finance: 'org_finance',
  ReadOnly: 'org_read_only',
} as const;
export type OrganizationRole = (typeof OrganizationRole)[keyof typeof OrganizationRole];

export const ConsentPurpose = {
  TermsOfService: 'terms_of_service',
  PrivacyNotice: 'privacy_notice',
  MarketingEmail: 'marketing_email',
  LocationSharing: 'location_sharing',
} as const;
export type ConsentPurpose = (typeof ConsentPurpose)[keyof typeof ConsentPurpose];

/**
 * A purpose nobody is asked for any more. CR-002 withdrew SMS, so marketing by
 * SMS can never happen: the API refuses it, and the database refuses a new
 * grant. A decision made before then is history, and history is evidence that
 * is never edited or hidden (ACC-034), so `GET /me/consent-records` can still
 * show one.
 */
export const RetiredConsentPurpose = {
  MarketingSms: 'marketing_sms',
} as const;
export type RetiredConsentPurpose =
  (typeof RetiredConsentPurpose)[keyof typeof RetiredConsentPurpose];

/** Any purpose a consent record can name: one offered now, or one retired. */
export type RecordedConsentPurpose = ConsentPurpose | RetiredConsentPurpose;

/** A consent record is an event. Withdrawal is a new record, never an edit (ACC-034). */
export const ConsentDecision = {
  Granted: 'granted',
  Withdrawn: 'withdrawn',
} as const;
export type ConsentDecision = (typeof ConsentDecision)[keyof typeof ConsentDecision];

/** The lawful basis a consent record rests on (ACC-032). */
export const LawfulBasis = {
  Consent: 'consent',
  Contract: 'contract',
  LegalObligation: 'legal_obligation',
  LegitimateInterests: 'legitimate_interests',
} as const;
export type LawfulBasis = (typeof LawfulBasis)[keyof typeof LawfulBasis];

/** Where a consent decision was captured (ACC-032). */
export const ConsentCaptureMechanism = {
  RegistrationForm: 'registration_form',
  AccountSettings: 'account_settings',
} as const;
export type ConsentCaptureMechanism =
  (typeof ConsentCaptureMechanism)[keyof typeof ConsentCaptureMechanism];

/** How a session was authenticated. */
export const AuthenticationMethod = {
  Password: 'password',
  Totp: 'totp',
  RecoveryCode: 'recovery_code',
} as const;
export type AuthenticationMethod = (typeof AuthenticationMethod)[keyof typeof AuthenticationMethod];

/**
 * Authenticator assurance, after NIST SP 800-63B: `aal1` is a single factor,
 * `aal2` is two. Platform staff roles only take effect at `aal2` (ACC-025).
 */
export const AssuranceLevel = {
  SingleFactor: 'aal1',
  MultiFactor: 'aal2',
} as const;
export type AssuranceLevel = (typeof AssuranceLevel)[keyof typeof AssuranceLevel];

export const MfaFactorType = {
  Totp: 'totp',
} as const;
export type MfaFactorType = (typeof MfaFactorType)[keyof typeof MfaFactorType];

/** `pending` until confirmed with a first code; `removed` keeps the row for the audit trail. */
export const MfaFactorStatus = {
  Pending: 'pending',
  Active: 'active',
  Removed: 'removed',
} as const;
export type MfaFactorStatus = (typeof MfaFactorStatus)[keyof typeof MfaFactorStatus];

/**
 * Why an account cannot be closed yet (ACC-037), in `unmetConditions` of a
 * `409 ACCOUNT_CLOSURE_BLOCKED`. The booking, payment and dispute reasons are
 * reported once those modules exist; each means "finish or resolve it first".
 */
export const AccountClosureBlocker = {
  /** A stay or viewing that is booked and not yet over. */
  ActiveBooking: 'active_booking',
  /** A payment or refund still being processed. */
  OpenPayment: 'open_payment',
  OpenDispute: 'open_dispute',
  /** A staff role is held: an administrator must remove it first. */
  StaffRole: 'staff_role',
} as const;
export type AccountClosureBlocker =
  (typeof AccountClosureBlocker)[keyof typeof AccountClosureBlocker];

export const SessionRevocationReason = {
  Logout: 'logout',
  RevokedByUser: 'revoked_by_user',
  PasswordChanged: 'password_changed',
  PasswordReset: 'password_reset',
  MfaChanged: 'mfa_changed',
  RefreshTokenReuse: 'refresh_token_reuse',
  AccountSuspended: 'account_suspended',
  AccountClosed: 'account_closed',
} as const;
export type SessionRevocationReason =
  (typeof SessionRevocationReason)[keyof typeof SessionRevocationReason];

/* ------------------------------------------------------------ organizations */

export const OrganizationType = {
  Agency: 'agency',
  Owner: 'owner',
  Developer: 'developer',
  HostOperator: 'host_operator',
  PropertyManager: 'property_manager',
} as const;
export type OrganizationType = (typeof OrganizationType)[keyof typeof OrganizationType];

export const OrganizationStatus = {
  Draft: 'draft',
  PendingVerification: 'pending_verification',
  Active: 'active',
  Suspended: 'suspended',
  Closed: 'closed',
} as const;
export type OrganizationStatus = (typeof OrganizationStatus)[keyof typeof OrganizationStatus];

/** What an `owner` organization is: a person holding property, or a company. */
export const OwnerKind = {
  Individual: 'individual',
  Company: 'company',
} as const;
export type OwnerKind = (typeof OwnerKind)[keyof typeof OwnerKind];

/** A removed membership is kept, so the record of what the member did stays attributable (ORG-012). */
export const MembershipStatus = {
  Active: 'active',
  Removed: 'removed',
} as const;
export type MembershipStatus = (typeof MembershipStatus)[keyof typeof MembershipStatus];

/** An invitation past `expiresAt` reads `expired`, whatever was stored. */
export const InvitationStatus = {
  Pending: 'pending',
  Accepted: 'accepted',
  Revoked: 'revoked',
  Expired: 'expired',
} as const;
export type InvitationStatus = (typeof InvitationStatus)[keyof typeof InvitationStatus];

/**
 * Where an agent's practising licence stands (ORG-013, LEG-002). Derived from
 * the licence verification on every read, never stored, so it cannot go stale.
 */
export const LicenceStatus = {
  /** No licence details recorded. */
  NotRecorded: 'not_recorded',
  /** Recorded, and never verified or verification refused. */
  Unverified: 'unverified',
  /** A verification case for it is open. */
  PendingVerification: 'pending_verification',
  /** Verified, and both the verification and the licence are in date. */
  Valid: 'valid',
  /** Was verified; the verification or the licence has lapsed. */
  Expired: 'expired',
} as const;
export type LicenceStatus = (typeof LicenceStatus)[keyof typeof LicenceStatus];

/**
 * Why an organization was sent a notice. Each is something that changed what
 * the organization may do, with the reason, so nobody learns of a lost
 * mandate by finding a listing gone (ORG-019).
 */
export const OrganizationNoticeKind = {
  OrganizationStatusChanged: 'organization_status_changed',
  MandateRevoked: 'mandate_revoked',
  MandateExpired: 'mandate_expired',
  VerificationExpired: 'verification_expired',
  /**
   * Content of the organization's was taken down, with the moderator's reason (TRU-029). `details.reasonCode`
   * is its category, a `ReportReason` (ADM-022), absent from notices written before 2026-12-18. `reference` is
   * the decision: its administrators appeal at `POST /moderation-decisions/{reference.id}/appeals`.
   */
  ContentTakenDown: 'content_taken_down',
  /** Its appeal was decided: upheld, so the content stays down, or overturned and restored (TRU-031). */
  ModerationAppealDecided: 'moderation_appeal_decided',
  /** A listing left publication, with the cause and reason (PROP-022). */
  ListingWithdrawn: 'listing_withdrawn',
  /** A published listing expires soon unless renewed (PROP-016). */
  ListingExpiring: 'listing_expiring',
  ListingExpired: 'listing_expired',
  /** A moderator decided a listing's review, with the reason on a rejection. */
  ListingReviewDecided: 'listing_review_decided',
  /** LEAD-012: a lead passed its first-response target unanswered, for the administrators. */
  LeadFirstResponseOverdue: 'lead_first_response_overdue',
  /** A listing was invoiced for its next period, by a member or by the system (MSG, fees). */
  ListingFeeInvoiceIssued: 'listing_fee_invoice_issued',
  /** A verified payment paid a listing's invoice; its receipt is ready (MSG, fees). */
  ListingFeeInvoicePaid: 'listing_fee_invoice_paid',
  /**
   * A listing's paid period ends soon and nothing is paid after it (MSG,
   * fees). `details.endsOn` is the date it ends. Where fee collection being
   * off moved the lapse past that date, `details.lapsesAt` is the instant
   * the listing lapses unless the next period is paid; such a reminder may
   * come after the period ended, once collection resumes.
   */
  ListingFeePeriodEnding: 'listing_fee_period_ending',
  /** A listing's fee payment was charged back: its period ended, and it lapses (FEE-019). */
  ListingFeeChargedBack: 'listing_fee_charged_back',
  /** ADS-023: a month of the organization's subscription was invoiced. */
  SubscriptionInvoiceIssued: 'subscription_invoice_issued',
  /** ADS-023: a verified payment paid a subscription invoice and granted its month. */
  SubscriptionInvoicePaid: 'subscription_invoice_paid',
  /**
   * ADS-024: a step of the dunning sequence: the month is unpaid, with the
   * day the entitlements end. `details.step` names the step.
   */
  SubscriptionPaymentOverdue: 'subscription_payment_overdue',
  /** ADS-024: the dunning sequence completed unpaid; the entitlements ended. No listing changed. */
  SubscriptionLapsed: 'subscription_lapsed',
  /** ADS-025: the subscription ended: cancelled at the end of its cover, or never paid. */
  SubscriptionEnded: 'subscription_ended',
  /**
   * FEE-019, as the product owner extended it to subscriptions on 2026-12-15:
   * a subscription payment was charged back. The month it paid for stopped
   * covering, with its entitlements; `details.endsOn` names the day. Where
   * an upgrade had already ended that month, under the upgrade rule first
   * set on 2026-12-15 and since replaced, `details.upgradedOn` names that
   * earlier day, and the chargeback ended nothing more. An upgrade no longer
   * ends a month, so only a month that rule ended carries it.
   */
  SubscriptionChargedBack: 'subscription_charged_back',
} as const;
export type OrganizationNoticeKind =
  (typeof OrganizationNoticeKind)[keyof typeof OrganizationNoticeKind];

export const MandateStatus = {
  Draft: 'draft',
  Active: 'active',
  Expired: 'expired',
  Revoked: 'revoked',
} as const;
export type MandateStatus = (typeof MandateStatus)[keyof typeof MandateStatus];

/* ------------------------------------------------------------ verification */

export const VerificationSubjectType = {
  IndividualIdentity: 'individual_identity',
  OrganizationLegal: 'organization_legal',
  AgencyLicence: 'agency_licence',
  PropertyAuthority: 'property_authority',
  PayoutBeneficiary: 'payout_beneficiary',
} as const;
export type VerificationSubjectType =
  (typeof VerificationSubjectType)[keyof typeof VerificationSubjectType];

export const VerificationStatus = {
  Draft: 'draft',
  Submitted: 'submitted',
  InReview: 'in_review',
  MoreInformationRequested: 'more_information_requested',
  Approved: 'approved',
  Rejected: 'rejected',
  Expired: 'expired',
} as const;
export type VerificationStatus = (typeof VerificationStatus)[keyof typeof VerificationStatus];

/* --------------------------------------------------------------- catalogue */

export const PropertyType = {
  ResidentialBuilding: 'residential_building',
  ApartmentBlock: 'apartment_block',
  SingleDwelling: 'single_dwelling',
  Land: 'land',
  Retail: 'retail',
  Office: 'office',
  Industrial: 'industrial',
  MixedUse: 'mixed_use',
} as const;
export type PropertyType = (typeof PropertyType)[keyof typeof PropertyType];

export const ListingIntent = {
  Sale: 'sale',
  LongTermRent: 'long_term_rent',
  CommercialLease: 'commercial_lease',
  ShortStay: 'short_stay',
} as const;
export type ListingIntent = (typeof ListingIntent)[keyof typeof ListingIntent];

export const PriceBasis = {
  TotalSalePrice: 'total_sale_price',
  PerMonth: 'per_month',
  PerAnnum: 'per_annum',
  PerSquareMetrePerAnnum: 'per_sqm_per_annum',
  PerNight: 'per_night',
} as const;
export type PriceBasis = (typeof PriceBasis)[keyof typeof PriceBasis];

export const ListingStatus = {
  Draft: 'draft',
  Submitted: 'submitted',
  InReview: 'in_review',
  Published: 'published',
  Paused: 'paused',
  Expired: 'expired',
  Withdrawn: 'withdrawn',
  LetOrSold: 'let_or_sold',
  Archived: 'archived',
} as const;
export type ListingStatus = (typeof ListingStatus)[keyof typeof ListingStatus];

export const AddressDisplayPolicy = {
  FullAddress: 'full_address',
  StreetOnly: 'street_only',
  ApproximateArea: 'approximate_area',
} as const;
export type AddressDisplayPolicy = (typeof AddressDisplayPolicy)[keyof typeof AddressDisplayPolicy];

export const MediaStatus = {
  AwaitingUpload: 'awaiting_upload',
  Scanning: 'scanning',
  PendingReview: 'pending_review',
  Approved: 'approved',
  Rejected: 'rejected',
} as const;
export type MediaStatus = (typeof MediaStatus)[keyof typeof MediaStatus];

/* -------------------------------------------------------- leads and viewings */

export const LeadStatus = {
  New: 'new',
  Assigned: 'assigned',
  Contacted: 'contacted',
  Qualified: 'qualified',
  ViewingArranged: 'viewing_arranged',
  OfferInProgress: 'offer_in_progress',
  Won: 'won',
  Lost: 'lost',
  Archived: 'archived',
} as const;
export type LeadStatus = (typeof LeadStatus)[keyof typeof LeadStatus];

export const OfferStatus = {
  Submitted: 'submitted',
  UnderConsideration: 'under_consideration',
  Countered: 'countered',
  Accepted: 'accepted',
  Declined: 'declined',
  Withdrawn: 'withdrawn',
  Lapsed: 'lapsed',
} as const;
export type OfferStatus = (typeof OfferStatus)[keyof typeof OfferStatus];

export const ViewingStatus = {
  Requested: 'requested',
  Proposed: 'proposed',
  Confirmed: 'confirmed',
  AgentEnRoute: 'agent_en_route',
  Arrived: 'arrived',
  InProgress: 'in_progress',
  Completed: 'completed',
  Cancelled: 'cancelled',
  NoShow: 'no_show',
} as const;
export type ViewingStatus = (typeof ViewingStatus)[keyof typeof ViewingStatus];

/* ----------------------------------------------------------------- tracking */

export const TrackingSessionStatus = {
  Requested: 'requested',
  Consented: 'consented',
  Active: 'active',
  Terminated: 'terminated',
  Declined: 'declined',
} as const;
export type TrackingSessionStatus =
  (typeof TrackingSessionStatus)[keyof typeof TrackingSessionStatus];

/** Every way a tracking session can end. INV-C requires a test per cause. */
export const TrackingTerminationCause = {
  ConsentRevoked: 'consent_revoked',
  Expired: 'expired',
  TaskCompleted: 'task_completed',
  TaskCancelled: 'task_cancelled',
  Reassigned: 'reassigned',
  AccountSuspended: 'account_suspended',
  OrganizationSuspended: 'organization_suspended',
} as const;
export type TrackingTerminationCause =
  (typeof TrackingTerminationCause)[keyof typeof TrackingTerminationCause];

/* ------------------------------------------------------ rates and inventory */

export const StayRestriction = {
  MinimumStay: 'minimum_stay',
  MaximumStay: 'maximum_stay',
  ClosedToArrival: 'closed_to_arrival',
  ClosedToDeparture: 'closed_to_departure',
} as const;
export type StayRestriction = (typeof StayRestriction)[keyof typeof StayRestriction];

export const ChargeBasis = {
  PerStay: 'per_stay',
  PerNight: 'per_night',
  PerGuestPerNight: 'per_guest_per_night',
  PercentageOfAccommodation: 'percentage_of_accommodation',
} as const;
export type ChargeBasis = (typeof ChargeBasis)[keyof typeof ChargeBasis];

/* ------------------------------------------------------------------ booking */

export const BookingStatus = {
  /** Guest payment only (dormant since ADR-0010): waiting for a verified payment. */
  PendingPayment: 'pending_payment',
  /**
   * A free reservation waiting for the listing organization to accept or
   * decline it. Its nights are claimed until it is decided or lapses (BOOK-043).
   */
  Requested: 'requested',
  Confirmed: 'confirmed',
  InStay: 'in_stay',
  Completed: 'completed',
  CancelledByGuest: 'cancelled_by_guest',
  CancelledByHost: 'cancelled_by_host',
  CancelledByPlatform: 'cancelled_by_platform',
  NoShow: 'no_show',
  Disputed: 'disputed',
  /** The listing organization declined the request; its nights went back (BOOK-044). */
  Declined: 'declined',
  /** Nobody answered the request in time; its nights went back (BOOK-045). */
  Expired: 'expired',
} as const;
export type BookingStatus = (typeof BookingStatus)[keyof typeof BookingStatus];

export const HoldStatus = {
  Active: 'active',
  Converted: 'converted',
  Released: 'released',
  Expired: 'expired',
} as const;
export type HoldStatus = (typeof HoldStatus)[keyof typeof HoldStatus];

/* ------------------------------------------------------------------ payment */

export const PaymentIntentStatus = {
  Created: 'created',
  Processing: 'processing',
  RequiresAction: 'requires_action',
  Succeeded: 'succeeded',
  Failed: 'failed',
  Expired: 'expired',
} as const;
export type PaymentIntentStatus = (typeof PaymentIntentStatus)[keyof typeof PaymentIntentStatus];

export const RefundStatus = {
  Requested: 'requested',
  Processing: 'processing',
  Settled: 'settled',
  Failed: 'failed',
  ManualSettlementRequired: 'manual_settlement_required',
} as const;
export type RefundStatus = (typeof RefundStatus)[keyof typeof RefundStatus];

export const LedgerAccountType = {
  ProviderClearing: 'provider_clearing',
  PlatformRevenue: 'platform_revenue',
  TaxCollected: 'tax_collected',
  SupplierLiability: 'supplier_liability',
  GuestPrepaymentLiability: 'guest_prepayment_liability',
  RefundsPayable: 'refunds_payable',
  Chargebacks: 'chargebacks',
  WriteOffs: 'write_offs',
  /** Sent to a supplier's beneficiary, not yet confirmed settled by the provider. */
  PayoutsInTransit: 'payouts_in_transit',
  /** The other side of a conversion: one posting in each currency passes through it (PAY-029). */
  CurrencyConversion: 'currency_conversion',
  /**
   * ADS-017: what one organization owes the platform for advertising billed
   * after delivery and not yet paid. Never money the platform holds.
   */
  OrganizationReceivable: 'organization_receivable',
} as const;
export type LedgerAccountType = (typeof LedgerAccountType)[keyof typeof LedgerAccountType];

/**
 * What a ledger posting records (ADR-0004). Each has a fixed shape of debits
 * and credits, documented where it is posted; `reversal` compensates any of
 * them, by reference (PAY-026).
 */
export const LedgerPostingKind = {
  /** The provider captured a guest's payment: clearing up, owed to the guest until earned. */
  PaymentCaptured: 'payment_captured',
  /** A confirmed stay's money divided: tax, the platform's commission, what each supplier is owed. */
  CommissionAccrued: 'commission_accrued',
  /** A refund decided: what it gives back comes out of where the payment went. */
  RefundOwed: 'refund_owed',
  /** The provider confirmed a refund settled. */
  RefundSettled: 'refund_settled',
  PayoutInitiated: 'payout_initiated',
  PayoutSettled: 'payout_settled',
  /** A payout the beneficiary's bank sent back: owed to the supplier again. */
  PayoutReturned: 'payout_returned',
  ChargebackOpened: 'chargeback_opened',
  /** The dispute was won: the provider returned the money. */
  ChargebackReversed: 'chargeback_reversed',
  /** The dispute was lost and the platform bears it. */
  ChargebackWrittenOff: 'chargeback_written_off',
  /** The dispute was lost and the supplier bears it, from what it is owed. */
  ChargebackRecovered: 'chargeback_recovered',
  /** One half of a conversion between currencies (PAY-029). */
  CurrencyConversion: 'currency_conversion',
  /** Compensates an earlier posting exactly, naming it, with a reason (PAY-026). */
  Reversal: 'reversal',
  /**
   * FEE-007, ADR-0010: a verified payment of a listing-fee invoice. Provider
   * clearing up, platform revenue earned, by the invoice's total, once.
   */
  ListingFeePaid: 'listing_fee_paid',
  /**
   * ADS-017: delivered advertising billed. The organization's receivable up,
   * platform revenue earned, by the bill's amount: exactly its deliveries.
   */
  AdvertisingBilled: 'advertising_billed',
  /**
   * ADS-023: a verified payment of a subscription invoice. Provider clearing
   * up, platform revenue earned, by the invoice's total, once.
   */
  SubscriptionPaid: 'subscription_paid',
} as const;
export type LedgerPostingKind = (typeof LedgerPostingKind)[keyof typeof LedgerPostingKind];

/** Something finance must look at (PAY-031, PAY-035, PAY-052). */
export const FinanceAlertKind = {
  /** The trial balance job found a posting, or a currency, whose debits and credits differ. */
  LedgerImbalance: 'ledger_imbalance',
  /**
   * A confirmed booking's commission could not be worked out from the terms
   * in force, so its prepayment stays undistributed until finance settles it.
   */
  CommissionUnresolved: 'commission_unresolved',
  /** A refund has failed repeatedly and is still being retried (PAY-035). */
  RefundRetrying: 'refund_retrying',
  /** A refund the platform will no longer retry or cannot fund: finance settles it by hand. */
  RefundManualSettlement: 'refund_manual_settlement',
  /** PAY-052: a reconciliation item has waited past its threshold unresolved. */
  ReconciliationItemAged: 'reconciliation_item_aged',
  /** PAY-053: a payer disputed a fee payment; evidence is due. */
  ListingFeeDisputeOpened: 'listing_fee_dispute_opened',
} as const;
export type FinanceAlertKind = (typeof FinanceAlertKind)[keyof typeof FinanceAlertKind];

/* ------------------------------------------------------------------ partner */

export const PartnerScope = {
  ListingsRead: 'listings:read',
  StorefrontsRead: 'storefronts:read',
  AvailabilityRead: 'availability:read',
  ReferralsWrite: 'referrals:write',
} as const;
export type PartnerScope = (typeof PartnerScope)[keyof typeof PartnerScope];

/* -------------------------------------------------------------------- audit */

export const AuditAction = {
  AuthRegistrationRequested: 'auth.registration.requested',
  /** Someone tried to register an address that already has an account. */
  AuthRegistrationExistingAccount: 'auth.registration.existing_account',
  AuthRegistrationCompleted: 'auth.registration.completed',
  AuthLoginSucceeded: 'auth.login.succeeded',
  AuthLoginFailed: 'auth.login.failed',
  AuthLogout: 'auth.logout',
  AuthSessionRevoked: 'auth.session.revoked',
  AuthTokenReuseDetected: 'auth.token.reuse_detected',
  AuthPasswordResetRequested: 'auth.password.reset_requested',
  AuthPasswordResetCompleted: 'auth.password.reset_completed',
  AuthPasswordChanged: 'auth.password.changed',
  AuthStepUpSucceeded: 'auth.step_up.succeeded',
  AuthStepUpFailed: 'auth.step_up.failed',
  AuthMfaChallengeIssued: 'auth.mfa.challenge_issued',
  AuthMfaChallengeFailed: 'auth.mfa.challenge_failed',
  AuthMfaEnrolmentStarted: 'auth.mfa.enrolment_started',
  AuthMfaEnrolled: 'auth.mfa.enrolled',
  AuthMfaRemoved: 'auth.mfa.removed',
  AuthMfaRecoveryCodesRegenerated: 'auth.mfa.recovery_codes_regenerated',
  AuthMfaRecoveryCodeUsed: 'auth.mfa.recovery_code_used',
  /** A code or recovery code that had already been accepted was presented again, and refused. */
  AuthMfaCodeReplayed: 'auth.mfa.code_replayed',
  /** ACC-030: a member of staff asked for a person's two-step verification to be reset. */
  AuthMfaResetRequested: 'auth.mfa.reset_requested',
  /** ACC-030: a second administrator checked the person out of band, and the reset took effect. */
  AuthMfaReset: 'auth.mfa.reset',
  /** ACC-030: a reset request was refused, or withdrawn, before it took effect. */
  AuthMfaResetRefused: 'auth.mfa.reset_refused',
  UserSuspended: 'user.suspended',
  UserReinstated: 'user.reinstated',
  /** ADM-019: staff warned the account's owner, with a reason code. Nothing is restricted. */
  UserWarned: 'user.warned',
  /** ADM-023: a warning was withdrawn. It stays in the record. */
  UserWarningWithdrawn: 'user.warning_withdrawn',
  /** ADM-024: staff moved a support case, or gave it to someone. */
  SupportCaseUpdated: 'support_case.updated',
  /** ADM-025: a requester agreed that support may view the site as them, for one case. */
  ImpersonationConsentGranted: 'impersonation.consent_granted',
  /** ADM-025: the requester withdrew that consent; any impersonation under it stops. */
  ImpersonationConsentWithdrawn: 'impersonation.consent_withdrawn',
  /** ADM-025: a member of support began viewing the site as a user, with a reason. */
  ImpersonationStarted: 'impersonation.started',
  /** ADM-025: an impersonation was ended before its time ran out. */
  ImpersonationEnded: 'impersonation.ended',
  /**
   * ADM-025: one request made while impersonating, recorded as support's and
   * never as the user's: `actorType` is `support`, `actorId` and
   * `impersonatorId` the member of staff, the target the user. Its metadata is
   * the method and the route, never a query string or a body.
   */
  ImpersonationRequest: 'impersonation.request',
  SettingChangeRequested: 'setting.change_requested',
  SettingChanged: 'setting.changed',
  SettingChangeRefused: 'setting.change_refused',
  UserPlatformRoleGranted: 'user.platform_role_granted',
  UserPlatformRoleRevoked: 'user.platform_role_revoked',
  UserProfileUpdated: 'user.profile_updated',
  UserClosed: 'user.closed',
  ConsentGranted: 'consent.granted',
  ConsentWithdrawn: 'consent.withdrawn',
  OrganizationCreated: 'organization.created',
  OrganizationStatusChanged: 'organization.status_changed',
  OrganizationInvitationCreated: 'organization.invitation_created',
  OrganizationInvitationRevoked: 'organization.invitation_revoked',
  OrganizationMemberJoined: 'organization.member_joined',
  OrganizationMemberRoleChanged: 'organization.member_role_changed',
  OrganizationMemberRemoved: 'organization.member_removed',
  AgentProfileChanged: 'organization.agent_profile_changed',
  BranchCreated: 'organization.branch_created',
  MandateGranted: 'mandate.granted',
  MandateAccepted: 'mandate.accepted',
  MandateRevised: 'mandate.revised',
  MandateExpired: 'mandate.expired',
  CommercialTermsSet: 'organization.commercial_terms_set',
  MandateRevoked: 'mandate.revoked',
  VerificationDecided: 'verification.decided',
  VerificationCaseOpened: 'verification.case_opened',
  VerificationCaseSubmitted: 'verification.case_submitted',
  VerificationCaseClaimed: 'verification.case_claimed',
  VerificationCaseReleased: 'verification.case_released',
  VerificationApprovalEnded: 'verification.approval_ended',
  EvidenceUploaded: 'verification.evidence_uploaded',
  EvidenceScanned: 'verification.evidence_scanned',
  /** A short-lived link to an evidence file was issued to an officer (TRU-010). */
  EvidenceAccessGranted: 'verification.evidence_access_granted',
  EvidenceDeleted: 'verification.evidence_deleted',
  ContentReported: 'moderation.content_reported',
  ModerationFlagClaimed: 'moderation.flag_claimed',
  ModerationFlagReleased: 'moderation.flag_released',
  ModerationDecided: 'moderation.decided',
  ModerationAppealed: 'moderation.appealed',
  ModerationAppealDecided: 'moderation.appeal_decided',
  PropertyCreated: 'property.created',
  PropertyUpdated: 'property.updated',
  PropertyArchived: 'property.archived',
  UnitCreated: 'unit.created',
  UnitUpdated: 'unit.updated',
  UnitArchived: 'unit.archived',
  ListingCreated: 'listing.created',
  ListingUpdated: 'listing.updated',
  ListingSubmitted: 'listing.submitted',
  ListingPublicationRefused: 'listing.publication_refused',
  ListingPaused: 'listing.paused',
  ListingExpired: 'listing.expired',
  ListingCompleted: 'listing.completed',
  ListingArchived: 'listing.archived',
  ListingReviewDecided: 'listing.review_decided',
  ListingReviewClaimed: 'listing.review_claimed',
  ListingAddressReleased: 'listing.address_released',
  ListingReviewReleased: 'listing.review_released',
  MediaUploadRequested: 'media.upload_requested',
  MediaUploaded: 'media.uploaded',
  MediaApproved: 'media.approved',
  MediaRejected: 'media.rejected',
  MediaRemoved: 'media.removed',
  ListingPublished: 'listing.published',
  ListingWithdrawn: 'listing.withdrawn',
  UserPhotoChanged: 'user.photo_changed',
  UserPhotoRemoved: 'user.photo_removed',
  OrganizationLogoChanged: 'organization.logo_changed',
  OrganizationLogoRemoved: 'organization.logo_removed',
  /** ADS-001, ADS-005: an organization created its storefront, claiming a slug. */
  StorefrontCreated: 'storefront.created',
  /** ADS-005: a storefront changed its slug, releasing the old one. */
  StorefrontSlugChanged: 'storefront.slug_changed',
  /** ADS-003: a branding asset was uploaded. */
  StorefrontAssetUploaded: 'storefront.asset_uploaded',
  /** ADS-003: a revision of a storefront's content was submitted for review. */
  StorefrontRevisionSubmitted: 'storefront_revision.submitted',
  /** ADS-003, ADS-006: submitted content was refused by the screen before review. */
  StorefrontRevisionRefused: 'storefront_revision.refused',
  /** ADS-003: a moderator approved or rejected a revision. */
  StorefrontRevisionDecided: 'storefront_revision.decided',
  /** ADS-006: a platform administrator added a content standard version. */
  StorefrontContentStandardAdded: 'storefront_content_standard.added',
  /** ADS-010: a platform administrator added a price to the advertising rate card. */
  AdPlacementRateAdded: 'ad_placement_rate.added',
  /** ADS-008: an organization created an advertising campaign. */
  AdCampaignCreated: 'ad_campaign.created',
  /** ADS-008: a campaign was paused, resumed, ended, renamed or its budget changed. */
  AdCampaignChanged: 'ad_campaign.changed',
  /** ADS-017: delivered advertising was billed and posted to the ledger. */
  AdCampaignBilled: 'ad_campaign.billed',
  PropertyImageAdded: 'property.image_added',
  PropertyImageRemoved: 'property.image_removed',
  MediaAddedFromGallery: 'media.added_from_gallery',
  SearchPromotionCreated: 'search_promotion.created',
  SearchPromotionEnded: 'search_promotion.ended',
  LeadAssigned: 'lead.assigned',
  LeadStatusChanged: 'lead.status_changed',
  LeadSettingsChanged: 'lead.settings_changed',
  OfferAccepted: 'offer.accepted',
  OfferDeclined: 'offer.declined',
  OfferWithdrawn: 'offer.withdrawn',
  OfferAcceptanceNoticeAdded: 'offer.acceptance_notice_added',
  ContactDisclosed: 'contact.disclosed',
  ViewingAssigned: 'viewing.assigned',
  ViewingCancelled: 'viewing.cancelled',
  ViewingCompleted: 'viewing.completed',
  ViewingSettingsChanged: 'viewing.settings_changed',
  TrackingConsentGranted: 'tracking.consent_granted',
  TrackingConsentDeclined: 'tracking.consent_declined',
  TrackingSessionTerminated: 'tracking.session_terminated',
  TrackingSamplesPurged: 'tracking.samples_purged',
  BookingStateChanged: 'booking.state_changed',
  CancellationPolicyVersionAdded: 'cancellation_policy.version_added',
  RatePlanChanged: 'rate_plan.changed',
  AvailabilityChanged: 'availability.changed',
  TaxRuleChanged: 'tax_rule.changed',
  /** BOOK-005, INV-B1: a client named a total the server did not compute. */
  StayPriceRejected: 'stay.price_rejected',
  PaymentSignatureRejected: 'payment.signature_rejected',
  ReconciliationRecorded: 'reconciliation.recorded',
  LedgerPosted: 'ledger.posted',
  /** PAY-026: a person reversed a posting, with a reason. */
  LedgerReversed: 'ledger.reversed',
  /** PAY-029: a person converted an amount between currencies, at a stated rate. */
  LedgerConverted: 'ledger.converted',
  FinanceAlertAcknowledged: 'finance_alert.acknowledged',
  PayoutApproved: 'payout.approved',
  /** PAY-049: an organization's payout details changed; its payouts wait for re-verification. */
  PayoutBeneficiaryChanged: 'payout_beneficiary.changed',
  /** FEE-001: a platform administrator scheduled a listing fee, from a date. */
  ListingFeeScheduled: 'listing_fee.scheduled',
  /** FEE-004: an organization was invoiced for a listing's next period. */
  ListingFeeInvoiceIssued: 'listing_fee_invoice.issued',
  /** An unpaid invoice whose period had already begun was replaced by a fresh one. */
  ListingFeeInvoiceVoided: 'listing_fee_invoice.voided',
  /** FEE-006, FEE-008: a verified provider event paid an invoice and granted its period. */
  ListingFeeInvoicePaid: 'listing_fee_invoice.paid',
  /** PAY-054: finance sent a dispute's evidence, assembled from stored records, to the provider. */
  ListingFeeDisputeEvidenceSubmitted: 'listing_fee_dispute.evidence_submitted',
  /** FEE-019: a lost dispute charged a fee payment back: reversed, its period ended. */
  ListingFeeChargedBack: 'listing_fee.charged_back',
  /** PAY-050: a reconciliation run recorded its result. */
  FeeReconciliationRun: 'fee_reconciliation.run',
  /** PAY-052: finance resolved a reconciliation item, with what it found. */
  FeeReconciliationItemResolved: 'fee_reconciliation_item.resolved',
  /** ADS-020: a platform administrator created a subscription plan. */
  SubscriptionPlanCreated: 'subscription_plan.created',
  /** ADS-020, ADS-026: a platform administrator published a version of a plan. */
  SubscriptionPlanVersionPublished: 'subscription_plan.version_published',
  /** ADS-025: an organization subscribed, accepting the version's terms. */
  SubscriptionStarted: 'subscription.started',
  /** A subscription was cancelled, its cancellation undone, or its next plan changed. */
  SubscriptionChanged: 'subscription.changed',
  /** ADS-024, ADS-025: a subscription lapsed or ended. */
  SubscriptionClosed: 'subscription.closed',
  /** ADS-023: a month of a subscription was invoiced. */
  SubscriptionInvoiceIssued: 'subscription_invoice.issued',
  /** An unpaid subscription invoice was voided, with its reason. */
  SubscriptionInvoiceVoided: 'subscription_invoice.voided',
  /** ADS-023: a verified provider event paid a subscription invoice and granted its month. */
  SubscriptionInvoicePaid: 'subscription_invoice.paid',
  /**
   * FEE-019 for subscriptions: a lost dispute reversed a subscription
   * payment and ended the month it paid for, by a record beside it.
   */
  SubscriptionInvoiceChargedBack: 'subscription_invoice.charged_back',
  /** PRT-001: a platform administrator registered a partner. */
  PartnerCreated: 'partner.created',
  /** PRT-001, PRT-007: a partner's contract, limits, contact or state changed. */
  PartnerUpdated: 'partner.updated',
  /** PRT-005, PRT-006: a scope was approved for a partner. */
  PartnerScopeApproved: 'partner.scope_approved',
  /** PRT-002, PRT-006: a credential was issued to a partner. Its key id, never its secret. */
  PartnerCredentialIssued: 'partner.credential_issued',
  /** PRT-002, PRT-006: a partner credential was revoked. */
  PartnerCredentialRevoked: 'partner.credential_revoked',
  /** PRT-019: a new version of what a partner's agreement counts as a conversion. */
  PartnerReferralTermsApproved: 'partner.referral_terms_approved',
  /** PRT-015, PRT-016: a signed referral link was issued to a partner. */
  PartnerReferralLinkIssued: 'partner.referral_link_issued',
  LocationAccessed: 'location.accessed',
  PartnerCredentialChanged: 'partner.credential_changed',
  ConfigurationChanged: 'configuration.changed',
  FeatureFlagChanged: 'feature_flag.changed',
  DataExported: 'data.exported',
  DataDeleted: 'data.deleted',
} as const;
export type AuditAction = (typeof AuditAction)[keyof typeof AuditAction];
