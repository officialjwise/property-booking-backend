/**
 * Everything a subject can be authorized to do.
 *
 * An action is checked against a specific resource inside the use-case, never
 * only on a route. Each action names exactly one resource type in
 * `ACTION_RESOURCE_TYPES`, and the compiler refuses an action without one.
 */
export const Action = {
  ProfileRead: 'profile.read',
  ProfileUpdate: 'profile.update',
  SessionList: 'session.list',
  SessionRevoke: 'session.revoke',
  SessionStepUp: 'session.step_up',
  CredentialChange: 'credential.change',
  PersonalDataExport: 'personal_data.export',
  MfaRead: 'mfa.read',
  MfaEnrol: 'mfa.enrol',
  MfaActivate: 'mfa.activate',
  MfaRemove: 'mfa.remove',
  MfaRecoveryCodesRegenerate: 'mfa.recovery_codes.regenerate',
  ConsentRead: 'consent.read',
  ConsentRecord: 'consent.record',
  AccountClose: 'account.close',
  UserSuspend: 'user.suspend',
  UserReinstate: 'user.reinstate',
  PlatformRoleGrant: 'platform_role.grant',
  PlatformRoleRevoke: 'platform_role.revoke',
  /** ACC-030: ask for a person's two-step verification to be reset. Administrators and support agents. */
  MfaResetRequest: 'mfa_reset.request',
  /** ACC-030: complete a reset, after an out-of-band identity check. An administrator who did not ask. */
  MfaResetApprove: 'mfa_reset.approve',
  /** ACC-030: refuse a pending reset, or withdraw one's own request. */
  MfaResetRefuse: 'mfa_reset.refuse',
  /** ACC-030: read the reset requests. Administrators and support agents. */
  MfaResetRead: 'mfa_reset.read',
  /** ADM-019: warn an account's owner, with a reason code. Administrators and support agents. */
  UserWarn: 'user.warn',
  /** ADM-023: withdraw a warning, which stays in the record. Administrators and support agents. */
  WarningWithdraw: 'warning.withdraw',
  /** ADM-019: read the warnings given. Administrators and support agents. */
  WarningRead: 'warning.read',
  /** ADM-024: open a support case about something of one's own. */
  SupportCaseOpen: 'support_case.open',
  /** ADM-024: read a case and its history. Its requester, or support staff, who alone see notes. */
  SupportCaseRead: 'support_case.read',
  /** ADM-024: write a message on a case. Its requester, or support staff. */
  SupportCaseReply: 'support_case.reply',
  /** ADM-024: write a note the requester never sees. Support staff, on someone else's case. */
  SupportCaseNote: 'support_case.note',
  /** ADM-024: move a case or give it to someone. Support staff, on someone else's case. */
  SupportCaseManage: 'support_case.manage',
  /** ADM-024: the queue of every case. Support staff. */
  SupportCaseQueueRead: 'support_case_queue.read',
  /** ADM-025: agree that support may view the site as oneself, for one case. Its requester, in person. */
  ImpersonationConsentGrant: 'impersonation_consent.grant',
  /** ADM-025: withdraw that consent. Its requester, in person. */
  ImpersonationConsentWithdraw: 'impersonation_consent.withdraw',
  /** ADM-025: view the site as a case's requester. Support staff, in person, freshly re-authenticated. */
  ImpersonationStart: 'impersonation.start',
  /** ADM-025: end an impersonation early. Whoever started it, or an administrator. */
  ImpersonationEnd: 'impersonation.end',
  /** ADM-028, ADM-030: read the settings, their history and the feature flags. Administrators. */
  SettingRead: 'setting.read',
  /** ADM-028, ADM-029: change a setting, or ask for a change a second person decides. Administrators. */
  SettingChange: 'setting.change',
  /** ADM-032: apply a change someone else asked for. An administrator who did not ask. */
  SettingChangeApprove: 'setting_change.approve',
  /** ADM-032: refuse a pending change, or withdraw one's own. Administrators. */
  SettingChangeRefuse: 'setting_change.refuse',
  /** ADM-008, ADM-033: how much of everything there is, and the work waiting. Any staff role. */
  PlatformOverviewRead: 'platform_overview.read',
  /** Find any account. Administrators and support agents. */
  PersonDirectoryRead: 'person_directory.read',
  /** Find any organization. The staff who may read one. */
  OrganizationDirectoryRead: 'organization_directory.read',
  /** Find any listing, in any state. The staff who may read one. */
  ListingDirectoryRead: 'listing_directory.read',
  /** Find any reservation. The staff who may read one. */
  BookingDirectoryRead: 'booking_directory.read',
  /** ADM-004: read the audit trail. Administrators. */
  AuditEventRead: 'audit_event.read',

  OrganizationCreate: 'organization.create',
  OrganizationRead: 'organization.read',
  OrganizationNoticesRead: 'organization.notices.read',
  OrganizationSuspend: 'organization.suspend',
  OrganizationReinstate: 'organization.reinstate',
  OrganizationClose: 'organization.close',
  MembershipList: 'membership.list',
  MembershipChangeRole: 'membership.change_role',
  MembershipRemove: 'membership.remove',
  InvitationCreate: 'invitation.create',
  InvitationRevoke: 'invitation.revoke',
  InvitationListOwn: 'invitation.list_own',
  InvitationAccept: 'invitation.accept',
  AgentProfileWrite: 'agent_profile.write',
  BranchCreate: 'branch.create',
  BranchList: 'branch.list',
  OrganizationLogoUpdate: 'organization_logo.update',
  OrganizationLogoRemove: 'organization_logo.remove',
  /** ADS-001, ADS-005: create the organization's storefront, claiming a slug. */
  StorefrontCreate: 'storefront.create',
  /** ADS-003, ADS-005: change the slug, upload branding, submit content for review. */
  StorefrontUpdate: 'storefront.update',
  /** See the storefront as its organization does: whether it is live, and why not. */
  StorefrontRead: 'storefront.read',
  /** ADS-003: the queue of storefront content waiting for a moderator. */
  StorefrontReviewQueueRead: 'storefront_review_queue.read',
  /** ADS-003: approve or reject submitted storefront content. */
  StorefrontReviewDecide: 'storefront_review.decide',
  /** ADS-006: add a version of the storefront content standard. */
  StorefrontContentStandardCreate: 'storefront_content_standard.create',
  /** ADS-008: create an advertising campaign for one of the organization's listings. */
  AdCampaignCreate: 'ad_campaign.create',
  /** ADS-016: see the organization's campaigns, their delivery, spend and bills. */
  AdCampaignRead: 'ad_campaign.read',
  /** ADS-008: pause, resume, end, rename or re-budget a campaign. */
  AdCampaignUpdate: 'ad_campaign.update',
  /** ADS-010: add a price to the advertising rate card. */
  AdPlacementRateCreate: 'ad_placement_rate.create',

  VerificationCaseOpen: 'verification_case.open',
  VerificationCaseRead: 'verification_case.read',
  VerificationCaseSubmit: 'verification_case.submit',
  VerificationEvidenceUpload: 'verification_evidence.upload',
  VerificationEvidenceList: 'verification_evidence.list',
  VerificationQueueRead: 'verification_queue.read',
  VerificationCaseClaim: 'verification_case.claim',
  VerificationCaseDecide: 'verification_case.decide',
  VerificationEvidenceAccess: 'verification_evidence.access',

  MandateGrant: 'mandate.grant',
  MandateRead: 'mandate.read',
  MandateAccept: 'mandate.accept',
  MandateRevise: 'mandate.revise',
  MandateRevoke: 'mandate.revoke',
  CommercialTermsRead: 'commercial_terms.read',
  CommercialTermsSet: 'commercial_terms.set',
  AuthorityRead: 'authority.read',

  ContentReport: 'content.report',
  ModerationQueueRead: 'moderation_queue.read',
  ModerationFlagRead: 'moderation_flag.read',
  ModerationFlagClaim: 'moderation_flag.claim',
  ModerationFlagDecide: 'moderation_flag.decide',
  /** ADM-019: take published content down without waiting for a report. Administrators and moderators. */
  ModerationTakeDown: 'moderation.take_down',
  ModerationDecisionList: 'moderation_decision.list',
  ModerationAppealCreate: 'moderation_appeal.create',
  ModerationAppealDecide: 'moderation_appeal.decide',

  PropertyCreate: 'property.create',
  PropertyList: 'property.list',
  PropertyRead: 'property.read',
  PropertyUpdate: 'property.update',
  PropertyArchive: 'property.archive',
  UnitCreate: 'unit.create',
  UnitList: 'unit.list',
  UnitRead: 'unit.read',
  UnitUpdate: 'unit.update',
  UnitArchive: 'unit.archive',
  ListingCreate: 'listing.create',
  ListingList: 'listing.list',
  ListingRead: 'listing.read',
  ListingUpdate: 'listing.update',
  ListingSubmit: 'listing.submit',
  ListingPublish: 'listing.publish',
  ListingPause: 'listing.pause',
  ListingWithdraw: 'listing.withdraw',
  ListingComplete: 'listing.complete',
  ListingArchive: 'listing.archive',
  ListingRevisionList: 'listing_revision.list',
  MediaCreate: 'media.create',
  MediaUpload: 'media.upload',
  MediaList: 'media.list',
  MediaRemove: 'media.remove',
  ListingReviewQueueRead: 'listing_review_queue.read',
  ListingReviewClaim: 'listing_review.claim',
  ListingReviewDecide: 'listing_review.decide',
  SearchPromotionCreate: 'search_promotion.create',
  SearchPromotionList: 'search_promotion.list',
  SearchPromotionEnd: 'search_promotion.end',
  SavedListingList: 'saved_listing.list',
  SavedListingChange: 'saved_listing.change',
  NotificationList: 'notification.list',
  NotificationChange: 'notification.change',

  EnquiryCreate: 'enquiry.create',
  EnquiryListOwn: 'enquiry.list_own',
  LeadList: 'lead.list',
  LeadRead: 'lead.read',
  LeadUpdate: 'lead.update',
  LeadAssign: 'lead.assign',
  LeadSettingsRead: 'lead_settings.read',
  LeadSettingsUpdate: 'lead_settings.update',
  LeadStatisticsRead: 'lead_statistics.read',
  ConversationListOwn: 'conversation.list_own',
  ConversationList: 'conversation.list',
  BookingConversationOpen: 'booking_conversation.open',
  ConversationRead: 'conversation.read',
  ConversationMessage: 'conversation.message',
  OfferCreate: 'offer.create',
  OfferRead: 'offer.read',
  OfferList: 'offer.list',
  OfferListOwn: 'offer.list_own',
  OfferRespond: 'offer.respond',
  OfferWithdraw: 'offer.withdraw',
  OfferAcceptanceNoticeCreate: 'offer_acceptance_notice.create',
  ContactDisclosureCreate: 'contact_disclosure.create',

  ViewingRequest: 'viewing.request',
  ViewingCreate: 'viewing.create',
  ViewingList: 'viewing.list',
  ViewingListOwn: 'viewing.list_own',
  ViewingRead: 'viewing.read',
  ViewingUpdate: 'viewing.update',
  ViewingPropose: 'viewing.propose',
  ViewingConfirm: 'viewing.confirm',
  ViewingCancel: 'viewing.cancel',
  ViewingComplete: 'viewing.complete',
  ViewingAssign: 'viewing.assign',
  ViewingAssignmentList: 'viewing_assignment.list',
  ViewingTravelRecord: 'viewing_travel.record',
  ViewingTravelList: 'viewing_travel.list',
  ViewingSettingsRead: 'viewing_settings.read',
  ViewingSettingsUpdate: 'viewing_settings.update',

  TrackingSessionCreate: 'tracking_session.create',
  TrackingSessionRead: 'tracking_session.read',
  TrackingConsentGrant: 'tracking_consent.grant',
  TrackingConsentDecline: 'tracking_consent.decline',
  TrackingConsentRevoke: 'tracking_consent.revoke',
  TrackingSampleSubmit: 'tracking_sample.submit',
  TrackingStreamOpen: 'tracking_stream.open',

  CancellationPolicyCreate: 'cancellation_policy.create',
  CancellationPolicyRead: 'cancellation_policy.read',
  RatePlanCreate: 'rate_plan.create',
  RatePlanRead: 'rate_plan.read',
  RatePlanUpdate: 'rate_plan.update',
  AvailabilityRead: 'availability.read',
  AvailabilityUpdate: 'availability.update',
  TaxRuleManage: 'tax_rule.manage',
  TaxRuleRead: 'tax_rule.read',
  StayQuoteCreate: 'stay_quote.create',
  StayQuoteRead: 'stay_quote.read',
  StayHoldCreate: 'stay_hold.create',
  StayHoldRead: 'stay_hold.read',
  StayHoldRelease: 'stay_hold.release',
  BookingCreate: 'booking.create',
  BookingListOwn: 'booking.list_own',
  BookingList: 'booking.list',
  BookingRead: 'booking.read',
  BookingCancel: 'booking.cancel',
  BookingAmend: 'booking.amend',
  BookingRecordStay: 'booking.record_stay',
  /** Accept or decline a requested reservation (BOOK-044). */
  BookingRespond: 'booking.respond',
  ReconciliationRead: 'reconciliation.read',

  LedgerRead: 'ledger.read',
  LedgerAdjust: 'ledger.adjust',
  FinanceAlertRead: 'finance_alert.read',
  FinanceAlertAcknowledge: 'finance_alert.acknowledge',

  PayoutBeneficiaryRead: 'payout_beneficiary.read',
  PayoutBeneficiarySet: 'payout_beneficiary.set',

  /** FEE-001: schedule a listing fee. Platform administrators, in person, freshly re-authenticated. */
  ListingFeeSet: 'listing_fee.set',
  /** FEE-004: invoice a listing's next period, and pay it. */
  ListingFeeInvoiceIssue: 'listing_fee_invoice.issue',
  ListingFeeInvoiceRead: 'listing_fee_invoice.read',
  /** PAY-053: read disputes of fee payments. Finance staff. */
  ListingFeeDisputeRead: 'listing_fee_dispute.read',
  /** PAY-054: submit a dispute's evidence; in the sandbox, report a dispute. Finance staff, in person. */
  ListingFeeDisputeRespond: 'listing_fee_dispute.respond',
  /** PAY-050, PAY-051: compare fee payments with the provider's settlement report. Finance staff, in person. */
  FeeReconciliationRun: 'fee_reconciliation.run',
  /** PAY-052: read the reconciliation queue. Finance staff. */
  FeeReconciliationRead: 'fee_reconciliation.read',
  /** PAY-052: record what finance found about an item. Finance staff, in person. */
  FeeReconciliationResolve: 'fee_reconciliation.resolve',

  /** ADS-020, ADS-026: create a subscription plan or publish a version of one. Platform administrators, in person, freshly re-authenticated. */
  SubscriptionPlanManage: 'subscription_plan.manage',
  /** ADS-020, ADS-021: see the organization's subscription, entitlements and subscription invoices. */
  SubscriptionRead: 'subscription.read',
  /** ADS-022, ADS-025: subscribe, cancel, undo a cancellation, or change the next month's plan. */
  SubscriptionManage: 'subscription.manage',
  /** ADS-023: pay a subscription invoice. */
  SubscriptionInvoicePay: 'subscription_invoice.pay',

  /** PRT-001 to PRT-007: register a partner, record its contract, approve its scope, issue or revoke its credentials. Platform administrators, in person, freshly re-authenticated. */
  PartnerManage: 'partner.manage',
  /** PRT-001, PRT-004, PRT-024: read the partner registry, credentials (never a secret), access log and channel adapters. Platform administrators. */
  PartnerRead: 'partner.read',

  /** ANL-014, ANL-015, ANL-019: an organization's own figures. Its administrators. */
  OrganizationAnalyticsRead: 'organization_analytics.read',
  /** ANL-009, ANL-010: the platform's revenue from the ledger. Platform administrators and finance. */
  PlatformRevenueRead: 'platform_revenue.read',
} as const;
export type Action = (typeof Action)[keyof typeof Action];

export const ALL_ACTIONS: readonly Action[] = Object.values(Action);
