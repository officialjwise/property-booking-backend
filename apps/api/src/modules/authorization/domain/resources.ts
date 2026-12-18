import type { OrganizationRole, PlatformRole } from '@officialjwise/property-booking-contracts';
import type { Action } from './actions';

/**
 * Resource descriptors.
 *
 * Plain values describing the specific thing being acted on, built by the
 * module that owns it. Authorization never loads a resource itself, which is
 * what keeps this module free of every other module's tables.
 */

/** A person's account, as the target of an action. */
export interface UserResource {
  readonly type: 'user';
  readonly id: string;
}

export interface SessionResource {
  readonly type: 'session';
  readonly id: string;
  readonly ownerId: string;
}

export interface MfaFactorResource {
  readonly type: 'mfa_factor';
  readonly id: string;
  readonly ownerId: string;
  /** Removing it would leave the owner with no active second factor. */
  readonly isLastActiveFactor: boolean;
}

/**
 * A person's account as the target of a staff action. It carries the staff
 * roles the account holds, because a staff account answers to administrators
 * alone.
 */
export interface ManagedAccountResource {
  readonly type: 'managed_account';
  readonly id: string;
  readonly platformRoles: readonly PlatformRole[];
}

/**
 * A request to reset a person's two-step verification (ACC-030). It carries
 * who asked, because whoever completes it must be someone else, and the
 * staff roles the account holds, because a staff account answers to
 * administrators alone.
 */
export interface MfaResetRequestResource {
  readonly type: 'mfa_reset_request';
  readonly userId: string;
  readonly requestedBy: string;
  readonly platformRoles: readonly PlatformRole[];
}

/**
 * A change to a setting waiting for its decision (ADM-032). It carries who
 * asked, because whoever applies it must be someone else.
 */
export interface SettingChangeResource {
  readonly type: 'setting_change';
  readonly requestedBy: string;
}

/** A support case (ADM-024). It carries its requester, who reads it as their own. */
export interface SupportCaseResource {
  readonly type: 'support_case';
  readonly requesterId: string;
}

/** One member of staff viewing the site as one user (ADM-025). */
export interface ImpersonationResource {
  readonly type: 'impersonation';
  readonly startedBy: string;
}

/** A platform role, held or to be held by a person. */
export interface PlatformRoleAssignmentResource {
  readonly type: 'platform_role_assignment';
  readonly userId: string;
  readonly role: PlatformRole;
}

/** An organization, as the target of reading it or acting on it as a whole. */
export interface OrganizationResource {
  readonly type: 'organization';
  readonly id: string;
}

/** A person's membership of an organization. */
export interface MembershipResource {
  readonly type: 'organization_membership';
  readonly organizationId: string;
  readonly userId: string;
  readonly role: OrganizationRole;
}

/**
 * An invitation to join an organization. Whether it is addressed to the
 * subject is decided by the use-case, which alone can compare the address
 * with the subject's verified one.
 */
export interface InvitationResource {
  readonly type: 'organization_invitation';
  readonly organizationId: string;
  readonly isAddressedToSubject: boolean;
}

/** The licence details an agent practises under, within one organization. */
export interface AgentProfileResource {
  readonly type: 'agent_profile';
  readonly organizationId: string;
  readonly userId: string;
}

/** A verification case, opened by an organization about something it answers for. */
export interface VerificationCaseResource {
  readonly type: 'verification_case';
  readonly organizationId: string;
}

/** A staff work queue as a whole: verification cases, moderation flags. */
export interface WorkQueueResource {
  readonly type: 'work_queue';
  readonly queue: 'verification' | 'moderation' | 'listing_review' | 'storefront_review';
}

/** A mandate: both parties may see it; the owner that granted it governs it. */
export interface MandateResource {
  readonly type: 'mandate';
  readonly grantingOrganizationId: string;
  readonly receivingOrganizationId: string;
}

/** Published content anyone signed in may report: whose it is. */
export interface ModeratedContentResource {
  readonly type: 'moderated_content';
  readonly organizationId: string;
}

/** A flag in the moderation queue, about an organization's content. */
export interface ModerationFlagResource {
  readonly type: 'moderation_flag';
  readonly organizationId: string;
}

/** A moderator's decision about an organization's content. */
export interface ModerationDecisionResource {
  readonly type: 'moderation_decision';
  readonly organizationId: string;
}

/** An appeal against a decision. Whoever made the decision may not decide it (TRU-030). */
export interface ModerationAppealResource {
  readonly type: 'moderation_appeal';
  readonly organizationId: string;
  readonly originalDeciderId: string;
}

/** A property, by its owning organization. PROP-001 to PROP-009. */
export interface PropertyResource {
  readonly type: 'property';
  readonly organizationId: string;
}

/** A unit, by its property's organization. PROP-006, PROP-007. */
export interface UnitResource {
  readonly type: 'unit';
  readonly organizationId: string;
}

/** A listing, by its publishing organization. PROP-010 to PROP-024. */
export interface ListingResource {
  readonly type: 'listing';
  readonly organizationId: string;
}

/** A listing's media item, by the listing's organization. PROP-025 to PROP-033. */
export interface MediaResource {
  readonly type: 'media';
  readonly organizationId: string;
}

/** A moderator's review of one version of a listing. PROP-015, gate condition 7. */
export interface ListingReviewResource {
  readonly type: 'listing_review';
  readonly organizationId: string;
}

/** A storefront revision waiting for a moderator (ADS-003). */
export interface StorefrontReviewResource {
  readonly type: 'storefront_review';
  readonly organizationId: string;
}

/**
 * Paid placement in search (SEA-021, SEA-022): every promotion on the
 * platform, or one by the organization whose listing it promotes.
 */
export interface SearchPromotionResource {
  readonly type: 'search_promotion';
  readonly organizationId: string | null;
}

/** A lead: the organization working it, and the person who enquired. LEAD-001 to LEAD-014. */
export interface LeadResource {
  readonly type: 'lead';
  readonly organizationId: string;
  readonly seekerUserId: string;
}

/** A conversation about a lead or a booking, between its two sides. MSG-001 to MSG-011. */
export interface ConversationResource {
  readonly type: 'conversation';
  readonly organizationId: string;
  readonly seekerUserId: string;
}

/**
 * An offer, visible to the person who made it, the organization handling
 * the listing and the property's owner, and to no other buyer (LEAD-022).
 */
export interface OfferResource {
  readonly type: 'offer';
  readonly organizationId: string;
  readonly ownerOrganizationId: string;
  readonly offerorUserId: string;
}

/** A viewing: the organization, the person viewing, and who attends. TRK-001 to TRK-015. */
export interface ViewingResource {
  readonly type: 'viewing';
  readonly organizationId: string;
  readonly seekerUserId: string;
  readonly attendeeUserIds: readonly string[];
}

/**
 * A live tracking session: the viewing's participants, and among them the
 * person whose position it would share. TRK-016 to TRK-042, ADR-0003.
 */
export interface TrackingSessionResource {
  readonly type: 'tracking_session';
  readonly organizationId: string;
  readonly participantUserIds: readonly string[];
}

/**
 * A short-stay booking: the organization that sold it (the listing's), the
 * organization whose unit it is, which differs under a mandate, and the
 * guest. BOOK-001 to BOOK-042.
 */
export interface BookingResource {
  readonly type: 'booking';
  readonly organizationId: string;
  readonly hostOrganizationId: string;
  readonly guestUserId: string;
}

/** Wording and settings platform administrators keep for the whole platform. */
export interface PlatformSettingResource {
  readonly type: 'platform_setting';
}

export type Resource =
  | BookingResource
  | LeadResource
  | ConversationResource
  | OfferResource
  | ViewingResource
  | TrackingSessionResource
  | PlatformSettingResource
  | SearchPromotionResource
  | ListingReviewResource
  | StorefrontReviewResource
  | PropertyResource
  | ListingResource
  | MediaResource
  | UnitResource
  | ModeratedContentResource
  | ModerationFlagResource
  | ModerationDecisionResource
  | ModerationAppealResource
  | MandateResource
  | VerificationCaseResource
  | WorkQueueResource
  | UserResource
  | SessionResource
  | MfaFactorResource
  | ManagedAccountResource
  | MfaResetRequestResource
  | SupportCaseResource
  | ImpersonationResource
  | SettingChangeResource
  | PlatformRoleAssignmentResource
  | OrganizationResource
  | MembershipResource
  | InvitationResource
  | AgentProfileResource;
export type ResourceType = Resource['type'];

/**
 * Which resource each action is evaluated against. `satisfies` makes a new
 * action without an entry here a compile error rather than a runtime surprise.
 */
export const ACTION_RESOURCE_TYPES = {
  'profile.read': 'user',
  'profile.update': 'user',
  'session.list': 'user',
  'session.revoke': 'session',
  'session.step_up': 'session',
  'credential.change': 'user',
  'personal_data.export': 'user',
  'mfa.read': 'user',
  'mfa.enrol': 'user',
  'mfa.activate': 'mfa_factor',
  'mfa.remove': 'mfa_factor',
  'mfa.recovery_codes.regenerate': 'user',
  'consent.read': 'user',
  'consent.record': 'user',
  'account.close': 'user',
  'user.suspend': 'managed_account',
  'user.reinstate': 'managed_account',
  'platform_role.grant': 'platform_role_assignment',
  'platform_role.revoke': 'platform_role_assignment',
  'mfa_reset.request': 'managed_account',
  'mfa_reset.approve': 'mfa_reset_request',
  'mfa_reset.refuse': 'mfa_reset_request',
  'mfa_reset.read': 'platform_setting',
  'user.warn': 'managed_account',
  'warning.withdraw': 'managed_account',
  'warning.read': 'platform_setting',
  'support_case.open': 'user',
  'support_case.read': 'support_case',
  'support_case.reply': 'support_case',
  'support_case.note': 'support_case',
  'support_case.manage': 'support_case',
  'support_case_queue.read': 'platform_setting',
  'impersonation_consent.grant': 'support_case',
  'impersonation_consent.withdraw': 'support_case',
  'impersonation.start': 'support_case',
  'impersonation.end': 'impersonation',
  'setting.read': 'platform_setting',
  'setting.change': 'platform_setting',
  'setting_change.approve': 'setting_change',
  'setting_change.refuse': 'setting_change',
  'platform_overview.read': 'platform_setting',
  'person_directory.read': 'platform_setting',
  'organization_directory.read': 'platform_setting',
  'listing_directory.read': 'platform_setting',
  'booking_directory.read': 'platform_setting',
  'audit_event.read': 'platform_setting',
  'organization.create': 'user',
  'organization.read': 'organization',
  'organization.notices.read': 'organization',
  'organization.suspend': 'organization',
  'organization.reinstate': 'organization',
  'organization.close': 'organization',
  'membership.list': 'organization',
  'membership.change_role': 'organization_membership',
  'membership.remove': 'organization_membership',
  'invitation.create': 'organization',
  'invitation.revoke': 'organization_invitation',
  'invitation.list_own': 'user',
  'invitation.accept': 'organization_invitation',
  'agent_profile.write': 'agent_profile',
  'branch.create': 'organization',
  'branch.list': 'organization',
  'organization_logo.update': 'organization',
  'organization_logo.remove': 'organization',
  'storefront.create': 'organization',
  'storefront.update': 'organization',
  'storefront.read': 'organization',
  'storefront_review_queue.read': 'work_queue',
  'storefront_review.decide': 'storefront_review',
  'storefront_content_standard.create': 'platform_setting',
  'ad_campaign.create': 'organization',
  'ad_campaign.read': 'organization',
  'ad_campaign.update': 'organization',
  'ad_placement_rate.create': 'platform_setting',
  'verification_case.open': 'verification_case',
  'verification_case.read': 'verification_case',
  'verification_case.submit': 'verification_case',
  'verification_evidence.upload': 'verification_case',
  'verification_evidence.list': 'verification_case',
  'verification_queue.read': 'work_queue',
  'verification_case.claim': 'verification_case',
  'verification_case.decide': 'verification_case',
  'verification_evidence.access': 'verification_case',
  'mandate.grant': 'organization',
  'mandate.read': 'mandate',
  'mandate.accept': 'mandate',
  'mandate.revise': 'mandate',
  'mandate.revoke': 'mandate',
  'commercial_terms.read': 'organization',
  'commercial_terms.set': 'organization',
  'authority.read': 'organization',
  'content.report': 'moderated_content',
  'moderation_queue.read': 'work_queue',
  'moderation_flag.read': 'moderation_flag',
  'moderation_flag.claim': 'moderation_flag',
  'moderation_flag.decide': 'moderation_flag',
  'moderation.take_down': 'moderated_content',
  'moderation_decision.list': 'organization',
  'moderation_appeal.create': 'moderation_decision',
  'moderation_appeal.decide': 'moderation_appeal',
  'property.create': 'organization',
  'property.list': 'organization',
  'property.read': 'property',
  'property.update': 'property',
  'property.archive': 'property',
  'unit.create': 'property',
  'unit.list': 'property',
  'unit.read': 'unit',
  'unit.update': 'unit',
  'unit.archive': 'unit',
  'listing.create': 'organization',
  'listing.list': 'organization',
  'listing.read': 'listing',
  'listing.update': 'listing',
  'listing.submit': 'listing',
  'listing.publish': 'listing',
  'listing.pause': 'listing',
  'listing.withdraw': 'listing',
  'listing.complete': 'listing',
  'listing.archive': 'listing',
  'listing_revision.list': 'listing',
  'media.create': 'listing',
  'media.upload': 'media',
  'media.list': 'listing',
  'media.remove': 'media',
  'listing_review_queue.read': 'work_queue',
  'listing_review.claim': 'listing_review',
  'listing_review.decide': 'listing_review',
  'search_promotion.create': 'search_promotion',
  'search_promotion.list': 'search_promotion',
  'search_promotion.end': 'search_promotion',
  'saved_listing.list': 'user',
  'saved_listing.change': 'user',
  'notification.list': 'user',
  'notification.change': 'user',
  'enquiry.create': 'listing',
  'enquiry.list_own': 'user',
  'lead.list': 'organization',
  'lead.read': 'lead',
  'lead.update': 'lead',
  'lead.assign': 'lead',
  'lead_settings.read': 'organization',
  'lead_settings.update': 'organization',
  'lead_statistics.read': 'organization',
  'conversation.list_own': 'user',
  'conversation.list': 'organization',
  'booking_conversation.open': 'booking',
  'conversation.read': 'conversation',
  'conversation.message': 'conversation',
  'offer.create': 'listing',
  'offer.read': 'offer',
  'offer.list': 'organization',
  'offer.list_own': 'user',
  'offer.respond': 'offer',
  'offer.withdraw': 'offer',
  'offer_acceptance_notice.create': 'platform_setting',
  'contact_disclosure.create': 'listing',
  'viewing.request': 'listing',
  'viewing.create': 'lead',
  'viewing.list': 'organization',
  'viewing.list_own': 'user',
  'viewing.read': 'viewing',
  'viewing.update': 'viewing',
  'viewing.propose': 'viewing',
  'viewing.confirm': 'viewing',
  'viewing.cancel': 'viewing',
  'viewing.complete': 'viewing',
  'viewing.assign': 'viewing',
  'viewing_assignment.list': 'viewing',
  'viewing_travel.record': 'viewing',
  'viewing_travel.list': 'viewing',
  'viewing_settings.read': 'organization',
  'viewing_settings.update': 'organization',
  'tracking_session.create': 'viewing',
  'tracking_session.read': 'tracking_session',
  'tracking_consent.grant': 'tracking_session',
  'tracking_consent.decline': 'tracking_session',
  'tracking_consent.revoke': 'tracking_session',
  'tracking_sample.submit': 'tracking_session',
  'tracking_stream.open': 'tracking_session',
  'cancellation_policy.create': 'organization',
  'cancellation_policy.read': 'organization',
  'rate_plan.create': 'unit',
  'rate_plan.read': 'unit',
  'rate_plan.update': 'unit',
  'availability.read': 'unit',
  'availability.update': 'unit',
  'tax_rule.manage': 'platform_setting',
  'tax_rule.read': 'platform_setting',
  'stay_quote.create': 'listing',
  'stay_quote.read': 'user',
  'stay_hold.create': 'user',
  'stay_hold.read': 'user',
  'stay_hold.release': 'user',
  'booking.create': 'user',
  'booking.list_own': 'user',
  'booking.list': 'organization',
  'booking.read': 'booking',
  'booking.cancel': 'booking',
  'booking.amend': 'booking',
  'booking.record_stay': 'booking',
  'booking.respond': 'booking',
  'reconciliation.read': 'platform_setting',
  'ledger.read': 'platform_setting',
  'ledger.adjust': 'platform_setting',
  'finance_alert.read': 'platform_setting',
  'finance_alert.acknowledge': 'platform_setting',
  'payout_beneficiary.read': 'organization',
  'payout_beneficiary.set': 'organization',
  'listing_fee.set': 'platform_setting',
  'listing_fee_invoice.issue': 'listing',
  'listing_fee_invoice.read': 'listing',
  'listing_fee_dispute.read': 'platform_setting',
  'listing_fee_dispute.respond': 'platform_setting',
  'fee_reconciliation.run': 'platform_setting',
  'fee_reconciliation.read': 'platform_setting',
  'fee_reconciliation.resolve': 'platform_setting',
  'subscription_plan.manage': 'platform_setting',
  'subscription.read': 'organization',
  'subscription.manage': 'organization',
  'subscription_invoice.pay': 'organization',
  'partner.manage': 'platform_setting',
  'partner.read': 'platform_setting',
  'organization_analytics.read': 'organization',
  'platform_revenue.read': 'platform_setting',
} as const satisfies Record<Action, ResourceType>;

export type ResourceFor<A extends Action> = Extract<
  Resource,
  { readonly type: (typeof ACTION_RESOURCE_TYPES)[A] }
>;
