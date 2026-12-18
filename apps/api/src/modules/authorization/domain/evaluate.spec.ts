import {
  AssuranceLevel,
  AuthenticationMethod,
  OrganizationRole,
  PartnerScope,
  PlatformRole,
  UserStatus,
} from '@officialjwise/property-booking-contracts';
import { ALL_ACTIONS, Action } from './actions';
import { DenialReason } from './decision';
import { evaluate } from './evaluate';
import { ACCOUNT_POLICIES } from './policies/account.policies';
import type { ResourceFor } from './resources';
import {
  STEP_UP_ACTIONS,
  STEP_UP_WINDOW_SECONDS,
  isStepUpFresh,
  stepUpValidUntil,
} from './step-up';
import {
  ANONYMOUS,
  holdsEffectiveRole,
  holdsInertRole,
  userSubject,
  type PartnerSubject,
  type Subject,
  type SubjectAuthentication,
  type UserSubject,
} from './subject';

/**
 * ADM-003 and NFR-026, at the level where they are cheapest to prove: the
 * decision function, over the full matrix of subject kinds, relationships to
 * the resource and actions. The end-to-end suite repeats the important cells
 * over HTTP; this file is where every cell is covered.
 */

const NOW = new Date('2026-06-01T12:00:00.000Z');
const OWNER = '11111111-1111-4111-8111-111111111111';
const STRANGER = '22222222-2222-4222-8222-222222222222';
const COLLEAGUE = '33333333-3333-4333-8333-333333333333';
const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SESSION = '44444444-4444-4444-8444-444444444444';

function user(
  userId: string,
  overrides: Partial<Parameters<typeof userSubject>[0]> = {},
): UserSubject {
  return userSubject({
    userId,
    sessionId: SESSION,
    userStatus: UserStatus.Active,
    assignedPlatformRoles: [],
    memberships: [],
    authentication: {
      assuranceLevel: AssuranceLevel.SingleFactor,
      methods: [AuthenticationMethod.Password],
      authenticatedAt: new Date(NOW.getTime() - 3_600_000),
      stepUpAt: null,
    },
    ...overrides,
  });
}

const multiFactor = {
  assuranceLevel: AssuranceLevel.MultiFactor,
  methods: [AuthenticationMethod.Password, AuthenticationMethod.Totp],
  authenticatedAt: new Date(NOW.getTime() - 3_600_000),
  stepUpAt: null,
};

const partner: PartnerSubject = {
  kind: 'partner',
  partnerId: '55555555-5555-4555-8555-555555555555',
  scopes: [PartnerScope.ListingsRead],
};

const FACTOR = '66666666-6666-4666-8666-666666666666';

/**
 * Every action's resource, about OWNER: their own account, session or factor
 * for the account actions, their account as the target of a staff action for
 * the administration ones. Keyed by action, so a new action without an entry
 * fails to compile.
 */
function ownersResource<A extends Action>(action: A): ResourceFor<A> {
  const resources: { [K in Action]: ResourceFor<K> } = {
    'profile.read': { type: 'user', id: OWNER },
    'profile.update': { type: 'user', id: OWNER },
    'session.list': { type: 'user', id: OWNER },
    'session.revoke': { type: 'session', id: SESSION, ownerId: OWNER },
    'session.step_up': { type: 'session', id: SESSION, ownerId: OWNER },
    'credential.change': { type: 'user', id: OWNER },
    'personal_data.export': { type: 'user', id: OWNER },
    'mfa.read': { type: 'user', id: OWNER },
    'mfa.enrol': { type: 'user', id: OWNER },
    'mfa.activate': { type: 'mfa_factor', id: FACTOR, ownerId: OWNER, isLastActiveFactor: false },
    'mfa.remove': { type: 'mfa_factor', id: FACTOR, ownerId: OWNER, isLastActiveFactor: true },
    'mfa.recovery_codes.regenerate': { type: 'user', id: OWNER },
    'consent.read': { type: 'user', id: OWNER },
    'consent.record': { type: 'user', id: OWNER },
    'account.close': { type: 'user', id: OWNER },
    'user.suspend': { type: 'managed_account', id: OWNER, platformRoles: [] },
    'user.reinstate': { type: 'managed_account', id: OWNER, platformRoles: [] },
    'platform_role.grant': {
      type: 'platform_role_assignment',
      userId: OWNER,
      role: PlatformRole.Moderator,
    },
    'platform_role.revoke': {
      type: 'platform_role_assignment',
      userId: OWNER,
      role: PlatformRole.Moderator,
    },
    'mfa_reset.request': { type: 'managed_account', id: OWNER, platformRoles: [] },
    'mfa_reset.approve': {
      type: 'mfa_reset_request',
      userId: OWNER,
      requestedBy: COLLEAGUE,
      platformRoles: [],
    },
    'mfa_reset.refuse': {
      type: 'mfa_reset_request',
      userId: OWNER,
      requestedBy: COLLEAGUE,
      platformRoles: [],
    },
    'mfa_reset.read': { type: 'platform_setting' },
    'user.warn': { type: 'managed_account', id: OWNER, platformRoles: [] },
    'warning.withdraw': { type: 'managed_account', id: OWNER, platformRoles: [] },
    'warning.read': { type: 'platform_setting' },
    'support_case.open': { type: 'user', id: OWNER },
    'support_case.read': { type: 'support_case', requesterId: OWNER },
    'support_case.reply': { type: 'support_case', requesterId: OWNER },
    'support_case.note': { type: 'support_case', requesterId: OWNER },
    'support_case.manage': { type: 'support_case', requesterId: OWNER },
    'support_case_queue.read': { type: 'platform_setting' },
    'impersonation_consent.grant': { type: 'support_case', requesterId: OWNER },
    'impersonation_consent.withdraw': { type: 'support_case', requesterId: OWNER },
    'impersonation.start': { type: 'support_case', requesterId: OWNER },
    'impersonation.end': { type: 'impersonation', startedBy: OWNER },
    'setting.read': { type: 'platform_setting' },
    'setting.change': { type: 'platform_setting' },
    'setting_change.approve': { type: 'setting_change', requestedBy: COLLEAGUE },
    'setting_change.refuse': { type: 'setting_change', requestedBy: COLLEAGUE },
    'platform_overview.read': { type: 'platform_setting' },
    'person_directory.read': { type: 'platform_setting' },
    'organization_directory.read': { type: 'platform_setting' },
    'listing_directory.read': { type: 'platform_setting' },
    'booking_directory.read': { type: 'platform_setting' },
    'audit_event.read': { type: 'platform_setting' },
    // Organization resources, in ORG_A; organization.policies.spec.ts covers them.
    'organization.create': { type: 'user', id: OWNER },
    'organization.read': { type: 'organization', id: ORG_A },
    'organization.notices.read': { type: 'organization', id: ORG_A },
    'organization.suspend': { type: 'organization', id: ORG_A },
    'organization.reinstate': { type: 'organization', id: ORG_A },
    'organization.close': { type: 'organization', id: ORG_A },
    'membership.list': { type: 'organization', id: ORG_A },
    'membership.change_role': {
      type: 'organization_membership',
      organizationId: ORG_A,
      userId: OWNER,
      role: OrganizationRole.Agent,
    },
    'membership.remove': {
      type: 'organization_membership',
      organizationId: ORG_A,
      userId: OWNER,
      role: OrganizationRole.Agent,
    },
    'invitation.create': { type: 'organization', id: ORG_A },
    'invitation.revoke': {
      type: 'organization_invitation',
      organizationId: ORG_A,
      isAddressedToSubject: false,
    },
    'invitation.list_own': { type: 'user', id: OWNER },
    'invitation.accept': {
      type: 'organization_invitation',
      organizationId: ORG_A,
      isAddressedToSubject: true,
    },
    'agent_profile.write': { type: 'agent_profile', organizationId: ORG_A, userId: OWNER },
    'branch.create': { type: 'organization', id: ORG_A },
    'branch.list': { type: 'organization', id: ORG_A },
    'organization_logo.update': { type: 'organization', id: ORG_A },
    'organization_logo.remove': { type: 'organization', id: ORG_A },
    'storefront.create': { type: 'organization', id: ORG_A },
    'storefront.update': { type: 'organization', id: ORG_A },
    'storefront.read': { type: 'organization', id: ORG_A },
    'storefront_review_queue.read': { type: 'work_queue', queue: 'storefront_review' },
    'storefront_review.decide': { type: 'storefront_review', organizationId: ORG_A },
    'storefront_content_standard.create': { type: 'platform_setting' },
    'ad_campaign.create': { type: 'organization', id: ORG_A },
    'ad_campaign.read': { type: 'organization', id: ORG_A },
    'ad_campaign.update': { type: 'organization', id: ORG_A },
    'ad_placement_rate.create': { type: 'platform_setting' },
    // Verification, in ORG_A; verification.policies.spec.ts covers them.
    'verification_case.open': { type: 'verification_case', organizationId: ORG_A },
    'verification_case.read': { type: 'verification_case', organizationId: ORG_A },
    'verification_case.submit': { type: 'verification_case', organizationId: ORG_A },
    'verification_evidence.upload': { type: 'verification_case', organizationId: ORG_A },
    'verification_evidence.list': { type: 'verification_case', organizationId: ORG_A },
    'verification_queue.read': { type: 'work_queue', queue: 'verification' },
    'verification_case.claim': { type: 'verification_case', organizationId: ORG_A },
    'verification_case.decide': { type: 'verification_case', organizationId: ORG_A },
    'verification_evidence.access': { type: 'verification_case', organizationId: ORG_A },
    // Authority, in ORG_A; authority.policies.spec.ts covers them.
    'mandate.grant': { type: 'organization', id: ORG_A },
    'mandate.read': {
      type: 'mandate',
      grantingOrganizationId: ORG_A,
      receivingOrganizationId: ORG_B,
    },
    'mandate.accept': {
      type: 'mandate',
      grantingOrganizationId: ORG_A,
      receivingOrganizationId: ORG_B,
    },
    'mandate.revise': {
      type: 'mandate',
      grantingOrganizationId: ORG_A,
      receivingOrganizationId: ORG_B,
    },
    'mandate.revoke': {
      type: 'mandate',
      grantingOrganizationId: ORG_A,
      receivingOrganizationId: ORG_B,
    },
    'commercial_terms.read': { type: 'organization', id: ORG_A },
    'commercial_terms.set': { type: 'organization', id: ORG_A },
    'authority.read': { type: 'organization', id: ORG_A },
    // Moderation, in ORG_A; moderation.policies.spec.ts covers them.
    'content.report': { type: 'moderated_content', organizationId: ORG_A },
    'moderation_queue.read': { type: 'work_queue', queue: 'moderation' },
    'moderation_flag.read': { type: 'moderation_flag', organizationId: ORG_A },
    'moderation_flag.claim': { type: 'moderation_flag', organizationId: ORG_A },
    'moderation_flag.decide': { type: 'moderation_flag', organizationId: ORG_A },
    'moderation.take_down': { type: 'moderated_content', organizationId: ORG_A },
    'moderation_decision.list': { type: 'organization', id: ORG_A },
    'moderation_appeal.create': { type: 'moderation_decision', organizationId: ORG_A },
    'moderation_appeal.decide': {
      type: 'moderation_appeal',
      organizationId: ORG_A,
      originalDeciderId: COLLEAGUE,
    },
    // Catalogue, in ORG_A; catalogue.policies.spec.ts covers them.
    'property.create': { type: 'organization', id: ORG_A },
    'property.list': { type: 'organization', id: ORG_A },
    'property.read': { type: 'property', organizationId: ORG_A },
    'property.update': { type: 'property', organizationId: ORG_A },
    'property.archive': { type: 'property', organizationId: ORG_A },
    'unit.create': { type: 'property', organizationId: ORG_A },
    'unit.list': { type: 'property', organizationId: ORG_A },
    'unit.read': { type: 'unit', organizationId: ORG_A },
    'unit.update': { type: 'unit', organizationId: ORG_A },
    'unit.archive': { type: 'unit', organizationId: ORG_A },
    'listing.create': { type: 'organization', id: ORG_A },
    'listing.list': { type: 'organization', id: ORG_A },
    'listing.read': { type: 'listing', organizationId: ORG_A },
    'listing.update': { type: 'listing', organizationId: ORG_A },
    'listing.submit': { type: 'listing', organizationId: ORG_A },
    'listing.publish': { type: 'listing', organizationId: ORG_A },
    'listing.pause': { type: 'listing', organizationId: ORG_A },
    'listing.withdraw': { type: 'listing', organizationId: ORG_A },
    'listing.complete': { type: 'listing', organizationId: ORG_A },
    'listing.archive': { type: 'listing', organizationId: ORG_A },
    'listing_revision.list': { type: 'listing', organizationId: ORG_A },
    'media.create': { type: 'listing', organizationId: ORG_A },
    'media.upload': { type: 'media', organizationId: ORG_A },
    'media.list': { type: 'listing', organizationId: ORG_A },
    'media.remove': { type: 'media', organizationId: ORG_A },
    'listing_review_queue.read': { type: 'work_queue', queue: 'listing_review' },
    'listing_review.claim': { type: 'listing_review', organizationId: ORG_A },
    'listing_review.decide': { type: 'listing_review', organizationId: ORG_A },
    'search_promotion.create': { type: 'search_promotion', organizationId: null },
    'search_promotion.list': { type: 'search_promotion', organizationId: null },
    'search_promotion.end': { type: 'search_promotion', organizationId: ORG_A },
    'saved_listing.list': { type: 'user', id: OWNER },
    'saved_listing.change': { type: 'user', id: OWNER },
    'notification.list': { type: 'user', id: OWNER },
    'notification.change': { type: 'user', id: OWNER },
    'enquiry.create': { type: 'listing', organizationId: ORG_A },
    'enquiry.list_own': { type: 'user', id: OWNER },
    'lead.list': { type: 'organization', id: ORG_A },
    'lead.read': { type: 'lead', organizationId: ORG_A, seekerUserId: OWNER },
    'lead.update': { type: 'lead', organizationId: ORG_A, seekerUserId: OWNER },
    'lead.assign': { type: 'lead', organizationId: ORG_A, seekerUserId: OWNER },
    'lead_settings.read': { type: 'organization', id: ORG_A },
    'lead_settings.update': { type: 'organization', id: ORG_A },
    'lead_statistics.read': { type: 'organization', id: ORG_A },
    'conversation.list_own': { type: 'user', id: OWNER },
    'conversation.list': { type: 'organization', id: ORG_A },
    'booking_conversation.open': {
      type: 'booking',
      organizationId: ORG_A,
      hostOrganizationId: ORG_A,
      guestUserId: OWNER,
    },
    'conversation.read': { type: 'conversation', organizationId: ORG_A, seekerUserId: OWNER },
    'conversation.message': { type: 'conversation', organizationId: ORG_A, seekerUserId: OWNER },
    'offer.create': { type: 'listing', organizationId: ORG_A },
    'offer.read': {
      type: 'offer',
      organizationId: ORG_A,
      ownerOrganizationId: ORG_A,
      offerorUserId: OWNER,
    },
    'offer.list': { type: 'organization', id: ORG_A },
    'offer.list_own': { type: 'user', id: OWNER },
    'offer.respond': {
      type: 'offer',
      organizationId: ORG_A,
      ownerOrganizationId: ORG_A,
      offerorUserId: OWNER,
    },
    'offer.withdraw': {
      type: 'offer',
      organizationId: ORG_A,
      ownerOrganizationId: ORG_A,
      offerorUserId: OWNER,
    },
    'offer_acceptance_notice.create': { type: 'platform_setting' },
    'contact_disclosure.create': { type: 'listing', organizationId: ORG_A },
    'viewing.request': { type: 'listing', organizationId: ORG_A },
    'viewing.create': { type: 'lead', organizationId: ORG_A, seekerUserId: OWNER },
    'viewing.list': { type: 'organization', id: ORG_A },
    'viewing.list_own': { type: 'user', id: OWNER },
    'viewing.read': {
      type: 'viewing',
      organizationId: ORG_A,
      seekerUserId: OWNER,
      attendeeUserIds: [COLLEAGUE],
    },
    'viewing.update': {
      type: 'viewing',
      organizationId: ORG_A,
      seekerUserId: OWNER,
      attendeeUserIds: [COLLEAGUE],
    },
    'viewing.propose': {
      type: 'viewing',
      organizationId: ORG_A,
      seekerUserId: OWNER,
      attendeeUserIds: [COLLEAGUE],
    },
    'viewing.confirm': {
      type: 'viewing',
      organizationId: ORG_A,
      seekerUserId: OWNER,
      attendeeUserIds: [COLLEAGUE],
    },
    'viewing.cancel': {
      type: 'viewing',
      organizationId: ORG_A,
      seekerUserId: OWNER,
      attendeeUserIds: [COLLEAGUE],
    },
    'viewing.complete': {
      type: 'viewing',
      organizationId: ORG_A,
      seekerUserId: OWNER,
      attendeeUserIds: [COLLEAGUE],
    },
    'viewing.assign': {
      type: 'viewing',
      organizationId: ORG_A,
      seekerUserId: OWNER,
      attendeeUserIds: [COLLEAGUE],
    },
    'viewing_assignment.list': {
      type: 'viewing',
      organizationId: ORG_A,
      seekerUserId: OWNER,
      attendeeUserIds: [COLLEAGUE],
    },
    'viewing_travel.record': {
      type: 'viewing',
      organizationId: ORG_A,
      seekerUserId: OWNER,
      attendeeUserIds: [COLLEAGUE],
    },
    'viewing_travel.list': {
      type: 'viewing',
      organizationId: ORG_A,
      seekerUserId: OWNER,
      attendeeUserIds: [COLLEAGUE],
    },
    'viewing_settings.read': { type: 'organization', id: ORG_A },
    'viewing_settings.update': { type: 'organization', id: ORG_A },
    'tracking_session.create': {
      type: 'viewing',
      organizationId: ORG_A,
      seekerUserId: OWNER,
      attendeeUserIds: [COLLEAGUE],
    },
    'tracking_session.read': {
      type: 'tracking_session',
      organizationId: ORG_A,
      participantUserIds: [OWNER, COLLEAGUE],
    },
    'tracking_consent.grant': {
      type: 'tracking_session',
      organizationId: ORG_A,
      participantUserIds: [OWNER, COLLEAGUE],
    },
    'tracking_consent.decline': {
      type: 'tracking_session',
      organizationId: ORG_A,
      participantUserIds: [OWNER, COLLEAGUE],
    },
    'tracking_consent.revoke': {
      type: 'tracking_session',
      organizationId: ORG_A,
      participantUserIds: [OWNER, COLLEAGUE],
    },
    'tracking_sample.submit': {
      type: 'tracking_session',
      organizationId: ORG_A,
      participantUserIds: [OWNER, COLLEAGUE],
    },
    'tracking_stream.open': {
      type: 'tracking_session',
      organizationId: ORG_A,
      participantUserIds: [OWNER, COLLEAGUE],
    },
    'cancellation_policy.create': { type: 'organization', id: ORG_A },
    'cancellation_policy.read': { type: 'organization', id: ORG_A },
    'rate_plan.create': { type: 'unit', organizationId: ORG_A },
    'rate_plan.read': { type: 'unit', organizationId: ORG_A },
    'rate_plan.update': { type: 'unit', organizationId: ORG_A },
    'availability.read': { type: 'unit', organizationId: ORG_A },
    'availability.update': { type: 'unit', organizationId: ORG_A },
    'tax_rule.manage': { type: 'platform_setting' },
    'tax_rule.read': { type: 'platform_setting' },
    'stay_quote.create': { type: 'listing', organizationId: ORG_A },
    'stay_quote.read': { type: 'user', id: OWNER },
    'stay_hold.create': { type: 'user', id: OWNER },
    'stay_hold.read': { type: 'user', id: OWNER },
    'stay_hold.release': { type: 'user', id: OWNER },
    'booking.create': { type: 'user', id: OWNER },
    'booking.list_own': { type: 'user', id: OWNER },
    'booking.list': { type: 'organization', id: ORG_A },
    'booking.read': {
      type: 'booking',
      organizationId: ORG_A,
      hostOrganizationId: ORG_B,
      guestUserId: OWNER,
    },
    'booking.cancel': {
      type: 'booking',
      organizationId: ORG_A,
      hostOrganizationId: ORG_B,
      guestUserId: OWNER,
    },
    'booking.amend': {
      type: 'booking',
      organizationId: ORG_A,
      hostOrganizationId: ORG_B,
      guestUserId: OWNER,
    },
    'booking.record_stay': {
      type: 'booking',
      organizationId: ORG_A,
      hostOrganizationId: ORG_B,
      guestUserId: OWNER,
    },
    'booking.respond': {
      type: 'booking',
      organizationId: ORG_A,
      hostOrganizationId: ORG_B,
      guestUserId: OWNER,
    },
    'reconciliation.read': { type: 'platform_setting' },
    'ledger.read': { type: 'platform_setting' },
    'ledger.adjust': { type: 'platform_setting' },
    'finance_alert.read': { type: 'platform_setting' },
    'finance_alert.acknowledge': { type: 'platform_setting' },
    'payout_beneficiary.read': { type: 'organization', id: ORG_A },
    'payout_beneficiary.set': { type: 'organization', id: ORG_A },
    'listing_fee.set': { type: 'platform_setting' },
    'listing_fee_invoice.issue': { type: 'listing', organizationId: ORG_A },
    'listing_fee_invoice.read': { type: 'listing', organizationId: ORG_A },
    'listing_fee_dispute.read': { type: 'platform_setting' },
    'listing_fee_dispute.respond': { type: 'platform_setting' },
    'fee_reconciliation.run': { type: 'platform_setting' },
    'fee_reconciliation.read': { type: 'platform_setting' },
    'fee_reconciliation.resolve': { type: 'platform_setting' },
    'subscription_plan.manage': { type: 'platform_setting' },
    'subscription.read': { type: 'organization', id: ORG_A },
    'subscription.manage': { type: 'organization', id: ORG_A },
    'subscription_invoice.pay': { type: 'organization', id: ORG_A },
    'partner.manage': { type: 'platform_setting' },
    'partner.read': { type: 'platform_setting' },
    'organization_analytics.read': { type: 'organization', id: ORG_A },
    'platform_revenue.read': { type: 'platform_setting' },
  };
  return resources[action];
}

/** Staff acting on other people's accounts. */
const ADMINISTRATION_ACTIONS: readonly Action[] = [
  Action.UserSuspend,
  Action.UserReinstate,
  Action.PlatformRoleGrant,
  Action.PlatformRoleRevoke,
  Action.MfaResetRequest,
  Action.MfaResetApprove,
  Action.MfaResetRefuse,
];
/**
 * A person's own account. Taken from the account area's policy table, so an
 * action added to another area is never mistaken for one of these.
 */
const ACCOUNT_ACTIONS = Object.keys(ACCOUNT_POLICIES) as Action[];

/** The roles that may take each staff action on an ordinary account. */
const MAY_ACT: Readonly<Record<string, readonly PlatformRole[]>> = {
  [Action.UserSuspend]: [PlatformRole.Administrator, PlatformRole.SupportAgent],
  [Action.UserReinstate]: [PlatformRole.Administrator, PlatformRole.SupportAgent],
  [Action.PlatformRoleGrant]: [PlatformRole.Administrator],
  [Action.PlatformRoleRevoke]: [PlatformRole.Administrator],
  // ACC-030: asked for or refused by an enforcer, completed by an administrator.
  [Action.MfaResetRequest]: [PlatformRole.Administrator, PlatformRole.SupportAgent],
  [Action.MfaResetApprove]: [PlatformRole.Administrator],
  [Action.MfaResetRefuse]: [PlatformRole.Administrator, PlatformRole.SupportAgent],
};

/** A staff member in a multi-factor session, freshly authenticated. */
function staff(
  roles: readonly PlatformRole[],
  overrides: Partial<Parameters<typeof userSubject>[0]> = {},
) {
  return user(STRANGER, {
    assignedPlatformRoles: roles,
    authentication: { ...multiFactor, authenticatedAt: new Date(NOW.getTime() - 60_000) },
    ...overrides,
  });
}

/** Signed in a minute ago: inside the step-up window. */
const freshly = {
  assuranceLevel: AssuranceLevel.SingleFactor,
  methods: [AuthenticationMethod.Password],
  authenticatedAt: new Date(NOW.getTime() - 60_000),
  stepUpAt: null,
};

describe('authorization decision (ADM-003, NFR-026)', () => {
  describe.each(ACCOUNT_ACTIONS)('%s on the owner’s resource', (action) => {
    const resource = ownersResource(action);

    it('is allowed for the owner, freshly authenticated', () => {
      expect(evaluate(user(OWNER, { authentication: freshly }), action, resource, NOW)).toEqual({
        allowed: true,
      });
    });

    it(
      STEP_UP_ACTIONS.has(action)
        ? 'needs a fresh step-up from an owner who signed in long ago'
        : 'needs no step-up from an owner who signed in long ago',
      () => {
        expect(evaluate(user(OWNER), action, resource, NOW)).toEqual(
          STEP_UP_ACTIONS.has(action)
            ? { allowed: false, reason: DenialReason.StepUpRequired, concealExistence: false }
            : { allowed: true },
        );
      },
    );

    it('is unauthenticated for an anonymous caller', () => {
      expect(evaluate(ANONYMOUS, action, resource, NOW)).toMatchObject({
        allowed: false,
        reason: DenialReason.Unauthenticated,
      });
    });

    it('is concealed from another user', () => {
      expect(evaluate(user(STRANGER), action, resource, NOW)).toMatchObject({
        allowed: false,
        reason: DenialReason.NotPermitted,
        concealExistence: true,
      });
    });

    it('is concealed from another organization’s administrator', () => {
      const otherOrgAdmin = user(STRANGER, {
        memberships: [{ organizationId: ORG_B, role: OrganizationRole.Administrator }],
      });
      expect(evaluate(otherOrgAdmin, action, resource, NOW)).toMatchObject({
        allowed: false,
        concealExistence: true,
      });
    });

    it('is concealed even from an administrator of the owner’s own organization', () => {
      // Organization roles govern organization resources. They never reach
      // into a member's personal account, sessions or factors.
      const sameOrgAdmin = user(COLLEAGUE, {
        memberships: [{ organizationId: ORG_A, role: OrganizationRole.Administrator }],
      });
      expect(evaluate(sameOrgAdmin, action, resource, NOW)).toMatchObject({
        allowed: false,
        concealExistence: true,
      });
    });

    it('is concealed from platform staff acting on someone else’s account', () => {
      const administrator = user(STRANGER, {
        assignedPlatformRoles: [PlatformRole.Administrator, PlatformRole.SupportAgent],
        authentication: multiFactor,
      });
      expect(evaluate(administrator, action, resource, NOW)).toMatchObject({
        allowed: false,
        concealExistence: true,
      });
    });

    it('is refused to a partner without revealing the resource', () => {
      expect(evaluate(partner, action, resource, NOW)).toMatchObject({
        allowed: false,
        concealExistence: true,
      });
    });
  });

  describe('impersonation', () => {
    const impersonated = user(OWNER, { impersonatorId: STRANGER });

    const lookingOnly: readonly Action[] = [
      Action.ProfileRead,
      Action.SessionList,
      Action.MfaRead,
      Action.ConsentRead,
      Action.NotificationList,
    ];

    it.each(lookingOnly)('still allows %s', (action) => {
      expect(evaluate(impersonated, action, ownersResource(action), NOW)).toEqual({
        allowed: true,
      });
    });

    it.each(ACCOUNT_ACTIONS.filter((action) => !lookingOnly.includes(action)))(
      'refuses %s: support may look, never act as the person',
      (action) => {
        expect(evaluate(impersonated, action, ownersResource(action), NOW)).toMatchObject({
          allowed: false,
          reason: DenialReason.ImpersonationForbidden,
          concealExistence: false,
        });
      },
    );
  });

  describe.each(ADMINISTRATION_ACTIONS)('%s by staff (ADM-001)', (action) => {
    const resource = ownersResource(action);
    const roles = MAY_ACT[action] ?? [];
    const needsStepUp = STEP_UP_ACTIONS.has(action);

    it.each(roles)('is allowed to %s in a multi-factor session', (role) => {
      expect(evaluate(staff([role]), action, resource, NOW)).toEqual({ allowed: true });
    });

    it.each(roles)('is inert for %s in a password-only session', (role) => {
      const passwordOnly = staff([role], { authentication: freshly });
      expect(evaluate(passwordOnly, action, resource, NOW)).toEqual({
        allowed: false,
        reason: DenialReason.MfaEnrolmentRequired,
        concealExistence: false,
      });
    });

    it('is refused, openly, to every other staff role', () => {
      for (const role of Object.values(PlatformRole).filter((held) => !roles.includes(held))) {
        expect(evaluate(staff([role]), action, resource, NOW)).toEqual({
          allowed: false,
          reason: DenialReason.NotPermitted,
          concealExistence: false,
        });
      }
    });

    it('is refused to a person without a staff role, and to organization administrators', () => {
      const orgAdmin = user(COLLEAGUE, {
        memberships: [{ organizationId: ORG_A, role: OrganizationRole.Administrator }],
        authentication: multiFactor,
      });
      for (const subject of [user(STRANGER, { authentication: multiFactor }), orgAdmin]) {
        expect(evaluate(subject, action, resource, NOW)).toMatchObject({
          allowed: false,
          reason: DenialReason.NotPermitted,
        });
      }
    });

    it('is refused on the actor’s own account', () => {
      const self = user(OWNER, {
        assignedPlatformRoles: [PlatformRole.Administrator],
        authentication: { ...multiFactor, authenticatedAt: new Date(NOW.getTime() - 60_000) },
      });
      expect(evaluate(self, action, resource, NOW)).toMatchObject({
        allowed: false,
        reason: DenialReason.NotPermitted,
      });
    });

    it('is refused to a support agent impersonating the staff member', () => {
      const impersonated = staff([PlatformRole.Administrator], { impersonatorId: COLLEAGUE });
      expect(evaluate(impersonated, action, resource, NOW)).toMatchObject({
        allowed: false,
        reason: DenialReason.ImpersonationForbidden,
      });
    });

    it('is unauthenticated for an anonymous caller and concealed from a partner', () => {
      expect(evaluate(ANONYMOUS, action, resource, NOW)).toMatchObject({
        reason: DenialReason.Unauthenticated,
      });
      expect(evaluate(partner, action, resource, NOW)).toMatchObject({ concealExistence: true });
    });

    it(
      needsStepUp
        ? 'needs a fresh step-up from an administrator who signed in long ago'
        : 'needs no step-up',
      () => {
        const signedInLongAgo = staff([PlatformRole.Administrator], {
          authentication: multiFactor,
        });
        expect(evaluate(signedInLongAgo, action, resource, NOW)).toEqual(
          needsStepUp
            ? { allowed: false, reason: DenialReason.StepUpRequired, concealExistence: false }
            : { allowed: true },
        );
      },
    );
  });

  describe('a staff account answers to administrators alone', () => {
    const staffAccount = (action: typeof Action.UserSuspend | typeof Action.UserReinstate) => ({
      ...ownersResource(action),
      platformRoles: [PlatformRole.Moderator],
    });

    it.each([Action.UserSuspend, Action.UserReinstate])(
      'refuses a support agent %s on a staff account',
      (action) => {
        expect(
          evaluate(staff([PlatformRole.SupportAgent]), action, staffAccount(action), NOW),
        ).toMatchObject({ allowed: false, reason: DenialReason.NotPermitted });
      },
    );

    it.each([Action.UserSuspend, Action.UserReinstate])(
      'allows an administrator %s on a staff account',
      (action) => {
        expect(
          evaluate(staff([PlatformRole.Administrator]), action, staffAccount(action), NOW),
        ).toEqual({ allowed: true });
      },
    );
  });

  describe('second factors (ACC-025)', () => {
    const lastFactor = ownersResource(Action.MfaRemove);
    const notLast = { ...lastFactor, isLastActiveFactor: false };
    const owner = (
      roles: readonly PlatformRole[],
      authentication: SubjectAuthentication = freshly,
    ) => user(OWNER, { assignedPlatformRoles: roles, authentication });

    it('lets a person without a staff role remove their last factor', () => {
      expect(evaluate(owner([]), Action.MfaRemove, lastFactor, NOW)).toEqual({ allowed: true });
    });

    it('refuses a staff member removing their last factor, even with the role inert', () => {
      for (const authentication of [
        freshly,
        { ...multiFactor, authenticatedAt: freshly.authenticatedAt },
      ]) {
        expect(
          evaluate(
            owner([PlatformRole.Moderator], authentication),
            Action.MfaRemove,
            lastFactor,
            NOW,
          ),
        ).toEqual({ allowed: false, reason: DenialReason.MfaMandatory, concealExistence: false });
      }
    });

    it('lets a staff member remove a factor that is not their last', () => {
      expect(evaluate(owner([PlatformRole.Moderator]), Action.MfaRemove, notLast, NOW)).toEqual({
        allowed: true,
      });
    });

    it('conceals another person’s factor before saying anything about it', () => {
      expect(
        evaluate(staff([PlatformRole.Administrator]), Action.MfaRemove, lastFactor, NOW),
      ).toMatchObject({ reason: DenialReason.NotPermitted, concealExistence: true });
    });
  });

  it('refuses a resource of the wrong type rather than coercing it', () => {
    const wrong = { type: 'user', id: OWNER } as unknown as ResourceFor<'session.revoke'>;

    expect(evaluate(user(OWNER), Action.SessionRevoke, wrong, NOW)).toMatchObject({
      allowed: false,
      reason: DenialReason.ResourceMismatch,
    });
  });

  it('covers every action in the catalogue', () => {
    // A new action without a matrix entry fails to compile in ownersResource;
    // this guards the runtime list against drifting from the type.
    expect(new Set(ALL_ACTIONS)).toEqual(new Set(Object.values(Action)));
  });
});

describe('effective platform roles (ACC-025, ADM-002)', () => {
  it('grants staff roles only in a multi-factor session', () => {
    const passwordOnly = user(OWNER, { assignedPlatformRoles: [PlatformRole.Administrator] });
    const twoFactor = user(OWNER, {
      assignedPlatformRoles: [PlatformRole.Administrator],
      authentication: multiFactor,
    });

    expect(passwordOnly.platformRoles).toEqual([]);
    expect(holdsEffectiveRole(passwordOnly, [PlatformRole.Administrator])).toBe(false);
    expect(holdsInertRole(passwordOnly, [PlatformRole.Administrator])).toBe(true);

    expect(twoFactor.platformRoles).toEqual([PlatformRole.Administrator]);
    expect(holdsEffectiveRole(twoFactor, [PlatformRole.Administrator])).toBe(true);
    expect(holdsInertRole(twoFactor, [PlatformRole.Administrator])).toBe(false);
  });

  it('reports neither for a role not held at all', () => {
    const plain = user(OWNER, { authentication: multiFactor });

    expect(holdsEffectiveRole(plain, [PlatformRole.Moderator])).toBe(false);
    expect(holdsInertRole(plain, [PlatformRole.Moderator])).toBe(false);
  });

  it('freezes the subject so a handler cannot grant itself a role', () => {
    // Deliberately defeating the readonly type to prove the runtime freeze.
    const subject = user(OWNER) as unknown as { platformRoles: PlatformRole[] };

    expect(() => subject.platformRoles.push(PlatformRole.Administrator)).toThrow(TypeError);
  });
});

describe('step-up freshness (ACC-029)', () => {
  const signedIn = (minutesAgo: number, stepUpMinutesAgo: number | null): Subject =>
    user(OWNER, {
      authentication: {
        assuranceLevel: AssuranceLevel.SingleFactor,
        methods: [AuthenticationMethod.Password],
        authenticatedAt: new Date(NOW.getTime() - minutesAgo * 60_000),
        stepUpAt:
          stepUpMinutesAgo === null ? null : new Date(NOW.getTime() - stepUpMinutesAgo * 60_000),
      },
    });

  it('counts a fresh sign-in as a step-up', () => {
    expect(isStepUpFresh(signedIn(1, null) as UserSubject, NOW)).toBe(true);
  });

  it('expires at exactly the window boundary, and not a millisecond later', () => {
    const subject = signedIn(STEP_UP_WINDOW_SECONDS / 60, null) as UserSubject;

    expect(isStepUpFresh(subject, NOW)).toBe(true);
    expect(isStepUpFresh(subject, new Date(NOW.getTime() + 1))).toBe(false);
  });

  it('uses the later of the sign-in and the last step-up', () => {
    const subject = signedIn(120, 2) as UserSubject;

    expect(isStepUpFresh(subject, NOW)).toBe(true);
    expect(stepUpValidUntil(subject).toISOString()).toBe('2026-06-01T12:03:00.000Z');
  });

  it('is stale long after sign-in with no step-up since', () => {
    expect(isStepUpFresh(signedIn(30, null) as UserSubject, NOW)).toBe(false);
  });

  it('is required for exactly the operations ACC-029 and ASVS 3.3.4 name, staff role changes, closure, a person’s own ledger entry, setting a listing fee, publishing a subscription plan, managing a partner, asking for or completing a staff reset of two-step verification, and changing a platform setting or applying someone else’s change', () => {
    expect([...STEP_UP_ACTIONS].sort()).toEqual(
      [
        Action.AccountClose,
        Action.CredentialChange,
        Action.LedgerAdjust,
        Action.MfaActivate,
        Action.MfaEnrol,
        Action.MfaRecoveryCodesRegenerate,
        Action.MfaRemove,
        Action.PersonalDataExport,
        Action.PlatformRoleGrant,
        Action.PlatformRoleRevoke,
        Action.PayoutBeneficiarySet,
        Action.ListingFeeSet,
        Action.SubscriptionPlanManage,
        // PRT-006: partner credentials, scopes and revocation.
        Action.PartnerManage,
        Action.SessionRevoke,
        // ACC-030: a staff reset of someone's two-step verification.
        Action.MfaResetRequest,
        Action.MfaResetApprove,
        // ADM-025: viewing the site as a user.
        Action.ImpersonationStart,
        // ADM-028, ADM-032: a platform setting, and a second person's approval of one.
        Action.SettingChange,
        Action.SettingChangeApprove,
      ].sort(),
    );
  });

  it('is never asked of someone who could not act anyway: the refusal comes first', () => {
    for (const action of STEP_UP_ACTIONS) {
      // Preserve the original concealment default. Only explicitly public staff
      // operations can return an open refusal, including the platform ledger.
      expect(evaluate(user(STRANGER), action, ownersResource(action), NOW)).toMatchObject({
        reason: DenialReason.NotPermitted,
        concealExistence:
          !ADMINISTRATION_ACTIONS.includes(action) &&
          action !== Action.LedgerAdjust &&
          action !== Action.ListingFeeSet &&
          action !== Action.SubscriptionPlanManage &&
          action !== Action.PartnerManage &&
          // A support-staff operation on a case, refused openly as noting or
          // assigning one is: the refusal names no case.
          action !== Action.ImpersonationStart &&
          action !== Action.SettingChange &&
          action !== Action.SettingChangeApprove,
      });
    }
  });

  it('applies to no account action that has no step-up requirement', () => {
    for (const action of ACCOUNT_ACTIONS) {
      if (!STEP_UP_ACTIONS.has(action)) {
        expect(evaluate(signedIn(600, null), action, ownersResource(action), NOW)).toEqual({
          allowed: true,
        });
      }
    }
  });
});
