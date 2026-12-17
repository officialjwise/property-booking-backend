import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  OrganizationNoticeKind,
  OrganizationRole,
  OrganizationType,
  OwnerKind,
  PlatformRole,
  CommissionBasis,
  ListingIntent,
  PayoutMethod,
  PayoutSchedule,
  UnitType,
  AddressDisplayPolicy,
  ListingReviewStatus,
  ListingStatus,
  VerificationOutcome,
  VerificationSubjectType,
  asIsoDate,
  FeeTaxTreatment,
  ListingFeeInvoiceStatus,
  AdCampaignState,
  AdChargeUnit,
  AdObjective,
  AdPlacement,
  AdPricingModel,
  LedgerAccountType,
  LedgerPostingKind,
  SubscriptionInvoiceStatus,
  SubscriptionState,
  AnalyticsEventName,
} from '@officialjwise/property-booking-contracts';
import type { ObjectLiteral } from 'typeorm';
import { OrganizationScope } from '../../src/modules/authorization/domain/organization-scope';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import { TenantScopedRepository } from '../../src/modules/authorization/infrastructure/tenant-scoped-repository';
import { CreateBranchUseCase } from '../../src/modules/organizations/application/branches/branch.use-cases';
import { InviteMemberUseCase } from '../../src/modules/organizations/application/invitations/invitation.use-cases';
import { OrganizationNoticeWriter } from '../../src/modules/organizations/application/notices/organization-notices';
import { PutAgentProfileUseCase } from '../../src/modules/organizations/application/profiles/put-agent-profile.use-case';
import { OrganizationTables } from '../../src/modules/organizations/infrastructure/organization-tables';
import {
  ClaimVerificationCaseUseCase,
  DecideVerificationCaseUseCase,
} from '../../src/modules/verification/application/review.use-cases';
import { VerificationTables } from '../../src/modules/verification/infrastructure/verification-tables';
import { GrantMandateUseCase } from '../../src/modules/mandates/application/mandate.use-cases';
import { MandateTables } from '../../src/modules/mandates/infrastructure/mandate-tables';
import { AppealModerationDecisionUseCase } from '../../src/modules/moderation/application/appeal.use-cases';
import { ModerationTables } from '../../src/modules/moderation/infrastructure/moderation-tables';
import { SetCommercialTermsUseCase } from '../../src/modules/organizations/application/commercial-terms/commercial-terms.use-cases';
import { PropertyEntity } from '../../src/modules/properties/infrastructure/property.entities';
import { PropertyTables } from '../../src/modules/properties/infrastructure/property-tables';
import { ListingTables } from '../../src/modules/listings/infrastructure/listing-tables';
import { MediaTables } from '../../src/modules/media/infrastructure/media-tables';
import { SearchTables } from '../../src/modules/search/infrastructure/search-tables';
import { LeadTables } from '../../src/modules/leads/infrastructure/lead-tables';
import { ViewingTables } from '../../src/modules/viewings/infrastructure/viewing-tables';
import { TrackingTables } from '../../src/modules/tracking/infrastructure/tracking-tables';
import { RateTables } from '../../src/modules/rates/infrastructure/rate-tables';
import { BookingTables } from '../../src/modules/bookings/infrastructure/booking-tables';
import { PayoutTables } from '../../src/modules/payouts/infrastructure/payout-tables';
import { FeeTables } from '../../src/modules/fees/infrastructure/fee-tables';
import { monthFrom, utcDateOf } from '../../src/modules/fees/domain/subscription-rules';
import { StorefrontTables } from '../../src/modules/storefronts/infrastructure/storefront-tables';
import { AdvertisingTables } from '../../src/modules/advertising/infrastructure/advertising-tables';
import { AnalyticsTables } from '../../src/modules/analytics/infrastructure/analytics-tables';
import { Ledger } from '../../src/modules/ledger/application/ledger';
import {
  credit,
  debit,
  platformAccount,
  receivableAccount,
} from '../../src/modules/ledger/domain/posting';
import {
  StayHoldEntity,
  StayQuoteEntity,
} from '../../src/modules/bookings/infrastructure/booking.entities';
import { truncateAll } from '../database-harness';
import { registerProperty } from '../support/authority-flows';
import { takenDownProfile } from '../support/moderation-flows';
import { submittedCase, verifyOrganization } from '../support/verification-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { addMember, createOrganization, person, staffPerson } from '../support/organization-flows';

interface OwnershipList {
  readonly entities: ReadonlyArray<{ entity: string; table: string; scopedBy: readonly string[] }>;
  readonly notOrganizationOwned: Readonly<Record<string, string>>;
}

const OWNERSHIP = JSON.parse(
  readFileSync(
    resolve(__dirname, '../../../../eslint-rules/organization-owned-entities.json'),
    'utf8',
  ),
) as OwnershipList;

/**
 * ORG-006 and ADR-0008, proven on the real organization-owned tables rather
 * than only on the fixture in tenant-scoping.spec.ts: through every table's
 * `TenantScopedRepository`, a query with no organization filter of its own
 * still returns only the caller's rows, a write cannot reach another tenant's
 * row, and the list the lint rule enforces matches the schema exactly.
 */
describe('tenant scoping on the real organization-owned tables (ORG-006, ADR-0008)', () => {
  let harness: ApplicationHarness;
  let agency: string;
  let owner: string;
  let other: string;
  let member: UserSubject;
  let staff: UserSubject;

  /** Every organization-owned table, with the column its rows belong to an organization by. */
  const TABLES: ReadonlyArray<{
    readonly table: string;
    readonly repository: TenantScopedRepository<ObjectLiteral>;
    /** Every organization the row belongs to: one, or both parties of a mandate. */
    readonly ownersOf: (row: ObjectLiteral) => string[];
    /** A change that would land if the row were reachable. */
    readonly touch: Record<string, unknown>;
    /** Set when the row's key is its organization column itself. */
    readonly keyIsOrganization?: string;
    /** The row's key, when it is not `id`. */
    readonly key?: string;
  }> = [
    {
      table: 'organizations',
      repository: OrganizationTables.organizations,
      ownersOf: (row) => [row.id as string],
      touch: { displayName: 'Tampered' },
      keyIsOrganization: 'id',
    },
    {
      table: 'owner_profiles',
      repository: OrganizationTables.ownerProfiles,
      ownersOf: byOrganization,
      touch: { ownerKind: 'individual' },
      keyIsOrganization: 'organizationId',
    },
    {
      table: 'organization_invitations',
      repository: OrganizationTables.invitations,
      ownersOf: byOrganization,
      touch: { role: 'org_administrator' },
    },
    {
      table: 'organization_memberships',
      repository: OrganizationTables.memberships,
      ownersOf: byOrganization,
      touch: { role: 'org_read_only' },
    },
    {
      table: 'agent_profiles',
      repository: OrganizationTables.agentProfiles,
      ownersOf: byOrganization,
      touch: { licenceClass: 'tampered' },
    },
    {
      table: 'branches',
      repository: OrganizationTables.branches,
      ownersOf: byOrganization,
      touch: { name: 'Tampered' },
    },
    {
      table: 'organization_notices',
      repository: OrganizationTables.notices,
      ownersOf: byOrganization,
      touch: { reason: 'Tampered' },
    },
    {
      table: 'verification_cases',
      repository: VerificationTables.cases,
      ownersOf: byOrganization,
      touch: { decisionReason: 'Tampered' },
    },
    {
      table: 'verification_case_transitions',
      repository: VerificationTables.transitions,
      ownersOf: byOrganization,
      touch: { reason: 'Tampered' },
    },
    {
      table: 'verification_decisions',
      repository: VerificationTables.decisions,
      ownersOf: byOrganization,
      touch: { reason: 'Tampered' },
    },
    {
      table: 'verification_evidence',
      repository: VerificationTables.evidence,
      ownersOf: byOrganization,
      touch: { kind: 'other' },
    },
    {
      table: 'verification_prechecks',
      repository: VerificationTables.prechecks,
      ownersOf: byOrganization,
      touch: { detail: 'Tampered' },
    },
    {
      table: 'commercial_terms',
      repository: OrganizationTables.commercialTerms,
      ownersOf: byOrganization,
      touch: { commissionRateBasisPoints: 1 },
    },
    {
      table: 'properties',
      repository: new TenantScopedRepository(PropertyEntity),
      ownersOf: byOrganization,
      touch: { createdAt: new Date(0) },
    },
    {
      table: 'units',
      repository: PropertyTables.units,
      ownersOf: byOrganization,
      touch: { capacity: 2 },
    },
    {
      table: 'property_images',
      repository: PropertyTables.images,
      ownersOf: byOrganization,
      touch: { caption: 'Tampered' },
    },
    {
      table: 'listings',
      repository: ListingTables.listings,
      ownersOf: byOrganization,
      touch: { title: 'Tampered' },
    },
    {
      table: 'listing_publications',
      repository: ListingTables.publications,
      ownersOf: byOrganization,
      touch: { contentVersion: 9 },
    },
    {
      table: 'listing_revisions',
      repository: ListingTables.revisions,
      ownersOf: byOrganization,
      touch: { material: true },
    },
    {
      table: 'listing_reviews',
      repository: ListingTables.reviews,
      ownersOf: byOrganization,
      touch: { reason: 'Tampered' },
    },
    {
      table: 'listing_address_releases',
      repository: ListingTables.releases,
      ownersOf: byOrganization,
      touch: { groundType: 'confirmed_booking' },
    },
    {
      table: 'media_items',
      repository: MediaTables.items,
      ownersOf: byOrganization,
      touch: { caption: 'Tampered' },
    },
    {
      table: 'media_variants',
      repository: MediaTables.variants,
      ownersOf: byOrganization,
      touch: { byteSize: 9 },
    },
    {
      table: 'mandates',
      repository: MandateTables.mandates,
      ownersOf: byParties,
      touch: { revocationReason: 'Tampered' },
    },
    {
      table: 'mandate_versions',
      repository: MandateTables.versions,
      ownersOf: byParties,
      touch: { commissionRateBasisPoints: 1 },
    },
    {
      table: 'mandate_coverages',
      repository: MandateTables.coverages,
      ownersOf: byParties,
      touch: { isLive: false },
    },
    {
      table: 'content_flags',
      repository: ModerationTables.flags,
      ownersOf: byOrganization,
      touch: { reportCount: 99 },
    },
    {
      table: 'content_reports',
      repository: ModerationTables.reports,
      ownersOf: byOrganization,
      touch: { details: 'Tampered' },
    },
    {
      table: 'moderation_decisions',
      repository: ModerationTables.decisions,
      ownersOf: byOrganization,
      touch: { reason: 'Tampered' },
    },
    {
      table: 'content_takedowns',
      repository: ModerationTables.takedowns,
      ownersOf: byOrganization,
      touch: { takenDownAt: new Date(0) },
    },
    {
      table: 'moderation_appeals',
      repository: ModerationTables.appeals,
      ownersOf: byOrganization,
      touch: { statement: 'Tampered' },
    },
    {
      table: 'organization_logos',
      repository: OrganizationTables.logos,
      ownersOf: byOrganization,
      touch: { byteSize: 9 },
      keyIsOrganization: 'organizationId',
    },
    {
      table: 'search_documents',
      repository: SearchTables.documents,
      ownersOf: byOrganization,
      touch: { title: 'Tampered' },
      key: 'listingId',
    },
    {
      table: 'search_promotions',
      repository: SearchTables.promotions,
      ownersOf: byOrganization,
      touch: { reason: 'Tampered' },
    },
    {
      table: 'lead_settings',
      repository: LeadTables.settings,
      ownersOf: byOrganization,
      touch: { firstResponseMinutes: 1 },
      keyIsOrganization: 'organizationId',
    },
    {
      table: 'leads',
      repository: LeadTables.leads,
      ownersOf: byOrganization,
      touch: { status: 'archived' },
    },
    {
      table: 'enquiries',
      repository: LeadTables.enquiries,
      ownersOf: byOrganization,
      touch: { message: 'Tampered' },
    },
    {
      table: 'lead_events',
      repository: LeadTables.events,
      ownersOf: byOrganization,
      touch: { actorUserId: null },
    },
    {
      table: 'conversations',
      repository: LeadTables.conversations,
      ownersOf: byOrganization,
      touch: { messageCount: 99 },
    },
    {
      table: 'conversation_messages',
      repository: LeadTables.messages,
      ownersOf: byOrganization,
      touch: { body: 'Tampered' },
    },
    {
      table: 'conversation_read_markers',
      repository: LeadTables.readMarkers,
      ownersOf: byOrganization,
      touch: { lastReadSentAt: new Date(0) },
      key: 'conversationId',
    },
    {
      table: 'offers',
      repository: LeadTables.offers,
      ownersOf: (row) => [row.organizationId as string, row.ownerOrganizationId as string],
      touch: { status: 'withdrawn' },
    },
    {
      table: 'contact_disclosures',
      repository: LeadTables.disclosures,
      ownersOf: byOrganization,
      touch: { disclosurePoint: 'on_request' },
    },
    {
      table: 'viewing_settings',
      repository: ViewingTables.settings,
      ownersOf: byOrganization,
      touch: { requireTwoPersonAttendance: true },
      keyIsOrganization: 'organizationId',
    },
    {
      table: 'viewings',
      repository: ViewingTables.viewings,
      ownersOf: byOrganization,
      touch: { safetyNote: 'Tampered' },
    },
    {
      table: 'viewing_assignments',
      repository: ViewingTables.assignments,
      ownersOf: byOrganization,
      touch: { endedAt: new Date(0) },
    },
    {
      table: 'viewing_travel_events',
      repository: ViewingTables.travel,
      ownersOf: byOrganization,
      touch: { note: 'Tampered' },
    },
    {
      table: 'tracking_sessions',
      repository: TrackingTables.sessions,
      ownersOf: byOrganization,
      touch: { lastSequence: 99 },
    },
    {
      table: 'tracking_consents',
      repository: TrackingTables.consents,
      ownersOf: byOrganization,
      touch: { revokedAt: new Date(0) },
    },
    {
      // Immutable by trigger as well: a change is a new version.
      table: 'cancellation_policies',
      repository: RateTables.policies,
      ownersOf: byOrganization,
      touch: { name: 'Tampered' },
    },
    {
      table: 'rate_plans',
      repository: RateTables.ratePlans,
      ownersOf: byOrganization,
      touch: { name: 'Tampered', version: 2 },
    },
    {
      // Keyed by (unit, date): each fixture unit has one date.
      table: 'availability_days',
      repository: RateTables.availability,
      ownersOf: byOrganization,
      touch: { closed: true },
      key: 'unitId',
    },
    {
      // The organization that sold the stay and the one whose unit it is.
      table: 'bookings',
      repository: BookingTables.bookings,
      ownersOf: (row) => [row.organizationId as string, row.hostOrganizationId as string],
      touch: { listingTitle: 'Tampered', version: 2 },
    },
    {
      table: 'payout_beneficiaries',
      repository: PayoutTables.beneficiaries,
      ownersOf: byOrganization,
      touch: { status: 'superseded', supersededAt: new Date(0) },
    },
    {
      table: 'listing_fee_invoices',
      repository: FeeTables.invoices,
      ownersOf: byOrganization,
      touch: { status: 'void', voidedAt: new Date(0) },
    },
    {
      table: 'organization_subscriptions',
      repository: FeeTables.subscriptions,
      ownersOf: byOrganization,
      touch: { cancelAtPeriodEnd: true, cancelRequestedAt: new Date(0), version: 2 },
    },
    {
      table: 'subscription_invoices',
      repository: FeeTables.subscriptionInvoices,
      ownersOf: byOrganization,
      touch: { status: 'void', voidedAt: new Date(0), voidReason: 'cancelled' },
    },
    {
      table: 'subscription_immediate_upgrades',
      repository: FeeTables.immediateUpgrades,
      ownersOf: byOrganization,
      touch: { takenAt: new Date(0) },
    },
    {
      table: 'storefronts',
      repository: StorefrontTables.storefronts,
      ownersOf: byOrganization,
      touch: { createdAt: new Date(0) },
      keyIsOrganization: 'organizationId',
    },
    {
      table: 'storefront_slugs',
      repository: StorefrontTables.slugs,
      ownersOf: byOrganization,
      touch: { slug: 'tampered' },
    },
    {
      table: 'storefront_assets',
      repository: StorefrontTables.assets,
      ownersOf: byOrganization,
      touch: { byteSize: 9 },
    },
    {
      table: 'storefront_revisions',
      repository: StorefrontTables.revisions,
      ownersOf: byOrganization,
      touch: { tagline: 'Tampered' },
    },
    {
      table: 'ad_campaigns',
      repository: AdvertisingTables.campaigns,
      ownersOf: byOrganization,
      touch: { name: 'Tampered' },
    },
    {
      table: 'ad_campaign_placements',
      repository: AdvertisingTables.placements,
      ownersOf: byOrganization,
      touch: { unitPriceMinor: '1' },
      key: 'campaignId',
    },
    {
      table: 'ad_deliveries',
      repository: AdvertisingTables.deliveries,
      ownersOf: byOrganization,
      touch: { chargedMinor: '0' },
    },
    {
      table: 'ad_campaign_bills',
      repository: AdvertisingTables.bills,
      ownersOf: byOrganization,
      touch: { amountMinor: '1' },
    },
    {
      table: 'analytics_events',
      repository: AnalyticsTables.events,
      ownersOf: byOrganization,
      touch: { correlationId: 'tampered' },
    },
  ];

  function byOrganization(row: ObjectLiteral): string[] {
    return [row.organizationId as string];
  }

  function byParties(row: ObjectLiteral): string[] {
    return [row.grantingOrganizationId as string, row.receivingOrganizationId as string];
  }

  /**
   * Phase 5's rows for one organization, inserted directly: a lead with its
   * enquiry, history and conversation, an offer and a disclosure, a viewing
   * with its attendee and travel, and a tracking session under consent.
   */
  async function engagementFixture(
    organizationId: string,
    listingId: string,
    propertyId: string,
    memberId: string,
    seekerId: string,
  ): Promise<void> {
    const m = harness.dataSource.manager;
    const scope = OrganizationScope.forSystem('event-reaction', [organizationId]);
    const now = harness.clock.now();
    const later = new Date(harness.clock.nowMs() + 2 * 86_400_000);
    const leadId = crypto.randomUUID();
    const conversationId = crypto.randomUUID();
    const messageId = crypto.randomUUID();
    const viewingId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    await LeadTables.settings.insert(m, scope, {
      organizationId,
      routingMode: 'manual',
      firstResponseMinutes: 240,
      roundRobinLastUserId: null,
      updatedAt: now,
      updatedBy: memberId,
    });
    await LeadTables.leads.insert(m, scope, {
      id: leadId,
      organizationId,
      listingId,
      seekerUserId: seekerId,
      intent: ListingIntent.Sale,
      status: 'new',
      lostReason: null,
      assigneeUserId: null,
      channel: 'web',
      referralCode: null,
      enquiryCount: 1,
      firstEnquiredAt: now,
      lastEnquiredAt: now,
      firstResponseDueAt: later,
      firstRespondedAt: null,
      escalatedAt: null,
      createdAt: now,
      updatedAt: now,
      version: 1,
    });
    await LeadTables.enquiries.insert(m, scope, {
      id: crypto.randomUUID(),
      organizationId,
      leadId,
      listingId,
      listingVersion: 1,
      seekerUserId: seekerId,
      channel: 'web',
      referralCode: null,
      message: 'Scoping fixture',
      contactDetected: false,
      createdAt: now,
    });
    await LeadTables.events.insert(m, scope, {
      id: crypto.randomUUID(),
      organizationId,
      leadId,
      type: 'created',
      fromStatus: null,
      toStatus: 'new',
      lostReason: null,
      assigneeUserId: null,
      actorUserId: seekerId,
      occurredAt: now,
    });
    await LeadTables.conversations.insert(m, scope, {
      id: conversationId,
      organizationId,
      leadId,
      listingId,
      seekerUserId: seekerId,
      messageCount: 1,
      lastMessageAt: now,
      createdAt: now,
    });
    await LeadTables.messages.insert(m, scope, {
      id: messageId,
      organizationId,
      conversationId,
      sequence: 1,
      authorUserId: seekerId,
      side: 'seeker',
      body: 'Scoping fixture',
      contactDetected: false,
      sentAt: now,
    });
    await LeadTables.readMarkers.insert(m, scope, {
      conversationId,
      userId: seekerId,
      organizationId,
      lastReadMessageId: messageId,
      lastReadSentAt: now,
      lastReadSequence: 1,
      updatedAt: now,
    });
    await LeadTables.offers.insert(m, scope, {
      id: crypto.randomUUID(),
      organizationId,
      ownerOrganizationId: organizationId,
      listingId,
      leadId,
      offerorUserId: seekerId,
      madeBy: 'offeror',
      madeByUserId: seekerId,
      amountMinor: '100',
      currency: 'GHS',
      conditions: null,
      expiresAt: later,
      status: 'submitted',
      previousOfferId: null,
      respondedAt: null,
      respondedBy: null,
      acceptanceNoticeVersion: null,
      createdAt: now,
      updatedAt: now,
    });
    await LeadTables.disclosures.insert(m, scope, {
      id: crypto.randomUUID(),
      organizationId,
      listingId,
      recipientUserId: seekerId,
      disclosedUserId: memberId,
      disclosurePoint: 'after_enquiry',
      disclosedAt: now,
    });
    await ViewingTables.settings.insert(m, scope, {
      organizationId,
      requireTwoPersonAttendance: false,
      updatedAt: now,
      updatedBy: memberId,
    });
    // A day ahead on Accra's clock, which is UTC all year.
    await ViewingTables.viewings.insert(m, scope, {
      id: viewingId,
      organizationId,
      listingId,
      propertyId,
      leadId,
      conversationId,
      seekerUserId: seekerId,
      status: 'confirmed',
      timeZone: 'Africa/Accra',
      localStart: '2026-06-02T10:00',
      durationMinutes: 60,
      startsAt: new Date('2026-06-02T10:00:00.000Z'),
      endsAt: new Date('2026-06-02T11:00:00.000Z'),
      accompanied: true,
      safetyNote: null,
      assigneeUserId: memberId,
      secondAttendeeUserId: null,
      cancellationReason: null,
      cancellationNote: null,
      cancelledSide: null,
      cancelledBy: null,
      cancelledAt: null,
      outcome: null,
      completedAt: null,
      createdBy: memberId,
      createdAt: now,
      updatedAt: now,
      version: 1,
    });
    await ViewingTables.assignments.insert(m, scope, {
      id: crypto.randomUUID(),
      organizationId,
      viewingId,
      userId: memberId,
      role: 'assignee',
      period: '[2026-06-02T10:00:00.000Z,2026-06-02T11:00:00.000Z)',
      assignedAt: now,
      assignedBy: memberId,
      endedAt: null,
    });
    await ViewingTables.travel.insert(m, scope, {
      id: crypto.randomUUID(),
      organizationId,
      viewingId,
      status: 'on_the_way',
      minutesLate: null,
      note: null,
      geofenceConfirmed: null,
      recordedBy: memberId,
      recordedAt: now,
    });
    await TrackingTables.sessions.insert(m, scope, {
      id: sessionId,
      organizationId,
      viewingId,
      sharerUserId: memberId,
      requestedBy: seekerId,
      status: 'consented',
      expiresAt: later,
      lastSequence: 0,
      lastRecordedAt: null,
      declinedAt: null,
      terminatedAt: null,
      terminationCause: null,
      samplesPurgedAt: null,
      samplesPurgedCount: null,
      createdAt: now,
      updatedAt: now,
    });
    await TrackingTables.consents.insert(m, scope, {
      id: crypto.randomUUID(),
      organizationId,
      sessionId,
      grantedBy: memberId,
      purpose: 'viewing_journey',
      recipients: [seekerId],
      captureMechanism: 'in_app_affirmation',
      affirmed: true,
      grantedAt: now,
      expiresAt: later,
      revokedAt: null,
      revokedBy: null,
    });
  }

  let bookingReferences = 0;

  /**
   * Phase 6's rows for a stay, inserted directly: a cancellation policy, a
   * rate plan and one date of the calendar for `host`'s unit, and a booking
   * of it sold by `seller` (the host itself, unless an agency sold it), with
   * the quote and hold it was made from. The quote and hold belong to the
   * guest, not to an organization, and are written without a scope.
   */
  async function stayFixture(input: {
    readonly seller: string;
    readonly host: string;
    readonly listingId: string;
    readonly propertyId: string;
    readonly unitId: string;
    readonly memberId: string;
    readonly guestId: string;
    /** False when the host's policy, plan and date already exist. */
    readonly calendar: boolean;
  }): Promise<void> {
    const m = harness.dataSource.manager;
    const hostScope = OrganizationScope.forSystem('stay-inventory', [input.host]);
    const now = harness.clock.now();
    const later = new Date(harness.clock.nowMs() + 86_400_000);
    const [arrival, departure] = ['2026-07-01', '2026-07-03'];
    const policyId = crypto.randomUUID();
    const ratePlanId = crypto.randomUUID();
    if (input.calendar) {
      await RateTables.policies.insert(m, hostScope, {
        id: policyId,
        policyId,
        organizationId: input.host,
        version: 1,
        name: 'Scoping fixture',
        wording: 'Scoping fixture',
        tiers: [{ daysBeforeArrival: 1, refundPercent: 100 }],
        createdBy: input.memberId,
        createdAt: now,
      });
      await RateTables.ratePlans.insert(m, hostScope, {
        id: ratePlanId,
        organizationId: input.host,
        unitId: input.unitId,
        name: 'Scoping fixture',
        currency: 'GHS',
        baseAmountMinor: '100',
        occupancyBasis: 'per_unit',
        cancellationPolicyId: policyId,
        activeFrom: arrival,
        activeUntil: null,
        status: 'active',
        overrides: [],
        charges: [],
        version: 1,
        createdBy: input.memberId,
        createdAt: now,
        updatedBy: input.memberId,
        updatedAt: now,
      });
      await RateTables.availability.insert(m, hostScope, {
        unitId: input.unitId,
        date: arrival,
        organizationId: input.host,
        capacity: 1,
        availableCount: 1,
        closed: false,
        minStay: null,
        maxStay: null,
        closedToArrival: false,
        closedToDeparture: false,
        updatedBy: input.memberId,
        updatedAt: now,
      });
    }
    const [plan] = await RateTables.ratePlans.find(m, hostScope, {
      where: { unitId: input.unitId },
    });
    const snapshot = {
      arrival,
      departure,
      total: { amountMinor: 200, currency: 'GHS' },
    } as unknown as StayQuoteEntity['snapshot'];
    const quoteId = crypto.randomUUID();
    const holdId = crypto.randomUUID();
    await m.getRepository(StayQuoteEntity).insert({
      id: quoteId,
      guestUserId: input.guestId,
      listingId: input.listingId,
      unitId: input.unitId,
      ratePlanId: plan!.id,
      ratePlanVersion: 1,
      cancellationPolicyId: plan!.cancellationPolicyId,
      arrivalDate: arrival,
      departureDate: departure,
      guests: 1,
      currency: 'GHS',
      totalMinor: '200',
      snapshot,
      createdAt: now,
      expiresAt: later,
    });
    await m.getRepository(StayHoldEntity).insert({
      id: holdId,
      quoteId,
      guestUserId: input.guestId,
      listingId: input.listingId,
      unitId: input.unitId,
      arrivalDate: arrival,
      departureDate: departure,
      status: 'expired',
      createdAt: now,
      expiresAt: later,
      endedAt: now,
    });
    bookingReferences += 1;
    await BookingTables.bookings.insert(
      m,
      OrganizationScope.forSystem('stay-inventory', [input.seller]),
      {
        id: crypto.randomUUID(),
        reference: `SCPE-000${bookingReferences}`,
        organizationId: input.seller,
        hostOrganizationId: input.host,
        listingId: input.listingId,
        propertyId: input.propertyId,
        unitId: input.unitId,
        guestUserId: input.guestId,
        holdId,
        quoteId,
        status: 'pending_payment',
        exclusive: false,
        arrivalDate: arrival,
        departureDate: departure,
        guests: 1,
        timeZone: 'Africa/Accra',
        currency: 'GHS',
        totalMinor: '200',
        paidMinor: '0',
        refundedMinor: '0',
        paymentState: 'awaiting_payment',
        // The dormant guest-payment shape (ADR-0010): paid through the platform, no deadline.
        collection: 'platform',
        respondBy: null,
        decidedAt: null,
        decidedByUserId: null,
        decisionReason: null,
        priceSnapshot: snapshot,
        listingTitle: 'Scoping fixture',
        confirmedAt: null,
        cancelledAt: null,
        cancelledBy: null,
        cancelledByUserId: null,
        cancellationReason: null,
        cancelledOn: null,
        createdAt: now,
        updatedAt: now,
        version: 1,
      },
    );
  }

  beforeAll(async () => {
    harness = await bootApplication();
    await truncateAll(harness.dataSource);

    // Three organizations with a row in every table: the owner the caller
    // belongs to, and an agency and another owner the caller has nothing to
    // do with. Owners, because only an owner has an owner profile.
    const agencyFounder = await person(harness, 'agency@example.test');
    const ownerFounder = await person(harness, 'owner@example.test');
    const otherFounder = await person(harness, 'other@example.test');
    const caller = await person(harness, 'caller@example.test');
    agency = await createOrganization(harness, agencyFounder);
    owner = await createOrganization(harness, ownerFounder, {
      type: OrganizationType.Owner,
      ownerKind: OwnerKind.Individual,
      displayName: 'Mensah Family',
    });
    other = await createOrganization(harness, otherFounder, {
      type: OrganizationType.Owner,
      ownerKind: OwnerKind.Company,
      displayName: 'Osei Holdings',
    });
    const licence = {
      licenceNumber: 'REAC/B/2026/1',
      licenceClass: 'broker',
      issuingAuthority: 'Real Estate Agency Council',
      licenceExpiresOn: asIsoDate('2027-06-30'),
    };
    const officer = await staffPerson(harness, 'officer@example.test', [
      PlatformRole.VerificationOfficer,
    ]);
    const finance = await staffPerson(harness, 'finance@example.test', [
      PlatformRole.FinanceOperator,
    ]);
    const moderator = await staffPerson(harness, 'moderator@example.test', [
      PlatformRole.Moderator,
    ]);
    const reporter = await person(harness, 'reporter@example.test');
    const propertyOf = new Map<string, string>();
    const unitOf = new Map<string, string>();
    const listingOf = new Map<string, string>();
    for (const [administrator, organizationId] of [
      [agencyFounder, agency],
      [ownerFounder, owner],
      [otherFounder, other],
    ] as const) {
      const subject = await administrator.subject();
      await harness.moduleRef
        .get(CreateBranchUseCase)
        .execute(subject, organizationId, 'Head office');
      await OrganizationTables.logos.insert(
        harness.dataSource.manager,
        OrganizationScope.forSystem('event-reaction', [organizationId]),
        {
          organizationId,
          status: 'approved',
          contentType: 'image/png',
          byteSize: 10,
          storageKey: `org-logos/${organizationId}/fixture`,
          uploadedBy: subject.userId,
          uploadedAt: harness.clock.now(),
          scannedAt: harness.clock.now(),
        },
      );
      await harness.moduleRef.get(InviteMemberUseCase).execute(subject, organizationId, {
        email: `pending@${organizationId}.test`,
        role: OrganizationRole.ReadOnly,
      });
      const { profile } = await harness.moduleRef
        .get(PutAgentProfileUseCase)
        .execute(subject, organizationId, administrator.userId, licence);
      // A licence case, evidenced, submitted (a pre-check) and decided.
      const caseId = await submittedCase(
        harness,
        administrator,
        organizationId,
        VerificationSubjectType.AgencyLicence,
        profile.id,
      );
      await harness.moduleRef
        .get(ClaimVerificationCaseUseCase)
        .execute(await officer.subject(), caseId);
      await harness.moduleRef
        .get(DecideVerificationCaseUseCase)
        .execute(await officer.subject(), caseId, {
          outcome: VerificationOutcome.Rejected,
          reason: 'Scoping fixture',
        });
      const propertyId = await registerProperty(harness, administrator, organizationId);
      propertyOf.set(organizationId, propertyId);
      // A unit on it, inserted directly: the use-case refuses a unit on an
      // identity-only property, but the table's scoping is what is proven here.
      const unitId = crypto.randomUUID();
      unitOf.set(organizationId, unitId);
      await PropertyTables.units.insert(
        harness.dataSource.manager,
        OrganizationScope.forSystem('event-reaction', [organizationId]),
        {
          id: unitId,
          organizationId,
          propertyId,
          reference: 'Scoping fixture',
          type: UnitType.Apartment,
          capacity: 1,
          createdBy: (await administrator.subject()).userId,
          createdAt: harness.clock.now(),
          updatedAt: harness.clock.now(),
        },
      );
      await PropertyTables.images.insert(
        harness.dataSource.manager,
        OrganizationScope.forSystem('event-reaction', [organizationId]),
        {
          id: crypto.randomUUID(),
          organizationId,
          propertyId,
          unitId: null,
          status: 'approved',
          contentType: 'image/png',
          byteSize: 10,
          caption: 'Scoping fixture',
          storageKey: `property-images/${propertyId}/fixture`,
          uploadedBy: (await administrator.subject()).userId,
          uploadedAt: harness.clock.now(),
          scannedAt: harness.clock.now(),
          removedAt: null,
          removedBy: null,
        },
      );
      // A listing on it, with one row in each of its tables, inserted directly.
      const listingScope = OrganizationScope.forSystem('event-reaction', [organizationId]);
      const actorId = (await administrator.subject()).userId;
      const listingId = crypto.randomUUID();
      listingOf.set(organizationId, listingId);
      await ListingTables.listings.insert(harness.dataSource.manager, listingScope, {
        id: listingId,
        organizationId,
        propertyId,
        intent: ListingIntent.Sale,
        status: ListingStatus.Draft,
        title: 'Scoping fixture',
        addressDisplayPolicy: AddressDisplayPolicy.ApproximateArea,
        contentVersion: 1,
        createdBy: actorId,
        createdAt: harness.clock.now(),
        updatedAt: harness.clock.now(),
      });
      await ListingTables.publications.insert(harness.dataSource.manager, listingScope, {
        id: crypto.randomUUID(),
        listingId,
        organizationId,
        contentVersion: 1,
        authorityBasis: 'ownership',
        mandateId: null,
        agentUserId: actorId,
        publishedBy: actorId,
        publishedAt: harness.clock.now(),
        expiresAt: harness.clock.now(),
      });
      await ListingTables.revisions.insert(harness.dataSource.manager, listingScope, {
        id: crypto.randomUUID(),
        listingId,
        organizationId,
        actorId,
        changedAt: harness.clock.now(),
        changed: ['title'],
        material: false,
        previous: { title: 'Before' },
        contentVersion: 1,
      });
      await ListingTables.reviews.insert(harness.dataSource.manager, listingScope, {
        id: crypto.randomUUID(),
        listingId,
        organizationId,
        contentVersion: 1,
        status: ListingReviewStatus.Pending,
        requestedBy: actorId,
        requestedAt: harness.clock.now(),
      });
      await ListingTables.releases.insert(harness.dataSource.manager, listingScope, {
        id: crypto.randomUUID(),
        listingId,
        organizationId,
        releasedTo: actorId,
        groundType: 'accepted_viewing',
        groundId: crypto.randomUUID(),
        releasedAt: harness.clock.now(),
      });
      const mediaId = crypto.randomUUID();
      await MediaTables.items.insert(harness.dataSource.manager, listingScope, {
        id: mediaId,
        organizationId,
        listingId,
        kind: 'video_link',
        status: 'approved',
        linkUrl: 'https://vimeo.com/1',
        linkProvider: 'vimeo.com',
        position: 0,
        rightsConfirmedBy: actorId,
        rightsConfirmedAt: harness.clock.now(),
        createdBy: actorId,
        createdAt: harness.clock.now(),
        updatedAt: harness.clock.now(),
        approvedAt: harness.clock.now(),
      });
      await MediaTables.variants.insert(harness.dataSource.manager, listingScope, {
        id: crypto.randomUUID(),
        mediaId,
        organizationId,
        name: 'display',
        contentType: 'image/jpeg',
        byteSize: 1,
        storageKey: `${organizationId}/${mediaId}/variants/display`,
        createdAt: harness.clock.now(),
      });
      await harness.moduleRef
        .get(SetCommercialTermsUseCase)
        .execute(await finance.subject(), organizationId, {
          commissionRateBasisPoints: 1000,
          payoutSchedule: PayoutSchedule.Monthly,
        });
      await harness.dataSource.transaction((manager) =>
        harness.moduleRef.get(OrganizationNoticeWriter).record(manager, {
          organizationId,
          kind: OrganizationNoticeKind.OrganizationStatusChanged,
          reason: 'Scoping fixture',
          reference: { type: 'organization', id: organizationId },
          sourceEventId: crypto.randomUUID(),
        }),
      );
      // Active, so its profile is published: reported, taken down and appealed.
      await verifyOrganization(harness, administrator, officer, organizationId);
      // Its listing's search document and a promotion, as the indexer and
      // an administrator would write them once the organization is active:
      // an organization leaving active takes its documents with it.
      const searchScope = OrganizationScope.forSystem('search-index', [organizationId]);
      await SearchTables.documents.insert(harness.dataSource.manager, searchScope, {
        listingId,
        organizationId,
        intent: ListingIntent.Sale,
        title: 'Scoping fixture',
        description: null,
        priceAmountMinor: '100',
        priceCurrency: 'GHS',
        priceBasis: 'total_sale_price',
        propertyType: null,
        bedrooms: null,
        bathrooms: null,
        floorAreaValue: null,
        floorAreaUnit: null,
        floorAreaSqm: null,
        maxOccupancy: null,
        landParcelSqm: null,
        landTenure: null,
        locality: 'Osu',
        administrativeArea: 'Greater Accra',
        country: 'GH',
        displayPrecision: AddressDisplayPolicy.ApproximateArea,
        displayLatitude: '5.555000',
        displayLongitude: '-0.175000',
        rankScore: 100,
        publishedAt: harness.clock.now(),
        indexedAt: harness.clock.now(),
      });
      await SearchTables.promotions.insert(harness.dataSource.manager, searchScope, {
        id: crypto.randomUUID(),
        listingId,
        organizationId,
        startsAt: harness.clock.now(),
        endsAt: new Date(harness.clock.nowMs() + 86_400_000),
        reason: 'Scoping fixture',
        createdBy: actorId,
        createdAt: harness.clock.now(),
        endedAt: null,
        endedBy: null,
      });
      await engagementFixture(organizationId, listingId, propertyId, actorId, reporter.userId);
      await PayoutTables.beneficiaries.insert(
        harness.dataSource.manager,
        OrganizationScope.forSystem('scheduled-sweep', [organizationId]),
        {
          id: crypto.randomUUID(),
          organizationId,
          version: 1,
          method: PayoutMethod.BankAccount,
          accountHolder: 'Scoping fixture',
          institutionCode: 'GCB',
          accountEnding: '7890',
          providerReference: `sbx_bf_${organizationId}`,
          status: 'current',
          createdBy: actorId,
          createdAt: harness.clock.now(),
          supersededAt: null,
        },
      );
      // A fee invoice for the listing, citing the sale fee in force.
      await harness.dataSource.query(
        `INSERT INTO listing_fees
           (id, intent, currency, amount_minor, tax_treatment, effective_from, reason, created_by, created_at)
         SELECT $1, 'sale', 'GHS', 15000, 'none', '2000-01-01', 'Scoping fixture', $2, '2000-01-01'
          WHERE NOT EXISTS (SELECT 1 FROM listing_fees WHERE intent = 'sale' AND currency = 'GHS')`,
        [crypto.randomUUID(), actorId],
      );
      const [saleFee] = await harness.dataSource.query<Array<{ id: string }>>(
        `SELECT id FROM listing_fees WHERE intent = 'sale' AND currency = 'GHS'`,
      );
      await FeeTables.invoices.insert(
        harness.dataSource.manager,
        OrganizationScope.forSystem('fee-billing', [organizationId]),
        {
          id: crypto.randomUUID(),
          organizationId,
          listingId,
          intent: ListingIntent.Sale,
          listingFeeId: saleFee!.id,
          currency: 'GHS',
          feeAmountMinor: '15000',
          taxTreatment: FeeTaxTreatment.None,
          taxAmountMinor: '0',
          totalAmountMinor: '15000',
          periodStart: '2026-01-01',
          periodEnd: '2026-02-01',
          timeZone: 'Africa/Accra',
          status: ListingFeeInvoiceStatus.Issued,
          provider: 'sandbox',
          providerReference: `sbx_fee_${organizationId}`,
          issueKey: `scoping-${organizationId}`,
          issuedBy: actorId,
          issuedAt: harness.clock.now(),
          paidAt: null,
          paidByEvent: null,
          voidedAt: null,
        },
      );
      // A subscription pending its first invoice, at the fixture plan's version.
      await harness.dataSource.query(
        `INSERT INTO subscription_plans (id, code, name, created_by, created_at)
         SELECT $1, 'scoping-fixture', 'Scoping fixture', $2, '2000-01-01'
          WHERE NOT EXISTS (SELECT 1 FROM subscription_plans WHERE code = 'scoping-fixture')`,
        [crypto.randomUUID(), actorId],
      );
      await harness.dataSource.query(
        `INSERT INTO subscription_plan_versions
           (id, plan_id, version, price_minor, currency, tax_treatment, promoted_placements,
            analytics_depth, feed_access, staff_seats, trial_days, terms, available_from, ends_at,
            created_by, created_at)
         SELECT $1, p.id, 1, 25000, 'GHS', 'none', ARRAY[]::text[], 'basic', false, NULL, 0,
                'Scoping fixture terms, billed monthly.', '2000-01-01', NULL, $2, '2000-01-01'
           FROM subscription_plans p
          WHERE p.code = 'scoping-fixture'
            AND NOT EXISTS (SELECT 1 FROM subscription_plan_versions v WHERE v.plan_id = p.id)`,
        [crypto.randomUUID(), actorId],
      );
      const [fixtureVersion] = await harness.dataSource.query<Array<{ id: string }>>(
        `SELECT v.id FROM subscription_plan_versions v
           JOIN subscription_plans p ON p.id = v.plan_id WHERE p.code = 'scoping-fixture'`,
      );
      const subscriptionScope = OrganizationScope.forSystem('subscription-billing', [
        organizationId,
      ]);
      const subscriptionId = crypto.randomUUID();
      const subscribedAt = harness.clock.now();
      const firstDay = utcDateOf(subscribedAt);
      await FeeTables.subscriptions.insert(harness.dataSource.manager, subscriptionScope, {
        id: subscriptionId,
        organizationId,
        planVersionId: fixtureVersion!.id,
        scheduledPlanVersionId: null,
        scheduledFrom: null,
        state: SubscriptionState.Pending,
        trialPlanId: null,
        cancelAtPeriodEnd: false,
        cancelRequestedAt: null,
        termsAcceptedAt: subscribedAt,
        subscribeKey: `scoping-${organizationId}`,
        startedBy: actorId,
        startedAt: subscribedAt,
        endedAt: null,
        endReason: null,
        version: 1,
      });
      await FeeTables.subscriptionInvoices.insert(harness.dataSource.manager, subscriptionScope, {
        id: crypto.randomUUID(),
        subscriptionId,
        organizationId,
        planVersionId: fixtureVersion!.id,
        currency: 'GHS',
        feeAmountMinor: '25000',
        taxTreatment: FeeTaxTreatment.None,
        taxAmountMinor: '0',
        totalAmountMinor: '25000',
        periodStart: firstDay,
        periodEnd: monthFrom(firstDay).end,
        status: SubscriptionInvoiceStatus.Issued,
        provider: 'sandbox',
        providerReference: `sbx_sub_${organizationId}`,
        issuedAt: subscribedAt,
        paidAt: null,
        paidByEvent: null,
        voidedAt: null,
        voidReason: null,
      });
      // The organization's immediate upgrade, not yet carried (ADR-0010, 2026-12-16).
      await FeeTables.immediateUpgrades.insert(harness.dataSource.manager, subscriptionScope, {
        id: crypto.randomUUID(),
        organizationId,
        subscriptionId,
        upgradedTo: fixtureVersion!.id,
        takenAt: subscribedAt,
        takenBy: actorId,
        carriedByInvoiceId: null,
        carriedAt: null,
      });
      // A storefront with its slug, a scanned logo and a revision waiting for review.
      const storefrontScope = OrganizationScope.forSystem('scheduled-sweep', [organizationId]);
      const logoId = crypto.randomUUID();
      await StorefrontTables.storefronts.insertMany(harness.dataSource.manager, storefrontScope, [
        { organizationId, createdBy: actorId, createdAt: harness.clock.now() },
      ]);
      await StorefrontTables.slugs.insertMany(harness.dataSource.manager, storefrontScope, [
        {
          id: crypto.randomUUID(),
          slug: `scoping-${organizationId.slice(0, 8)}`,
          organizationId,
          claimedBy: actorId,
        },
      ]);
      await StorefrontTables.assets.insert(harness.dataSource.manager, storefrontScope, {
        id: logoId,
        organizationId,
        kind: 'logo',
        status: 'approved',
        contentType: 'image/jpeg',
        byteSize: 1,
        storageKey: `storefront-assets/${organizationId}/scoping`,
        uploadedBy: actorId,
        uploadedAt: harness.clock.now(),
        scannedAt: harness.clock.now(),
      });
      await StorefrontTables.revisions.insert(harness.dataSource.manager, storefrontScope, {
        id: crypto.randomUUID(),
        organizationId,
        version: 1,
        status: 'submitted',
        tagline: 'Scoping fixture',
        about: null,
        accentColour: null,
        logoAssetId: logoId,
        bannerAssetId: null,
        contentStandardVersion: 'placeholder-2026-12',
        submittedBy: actorId,
        submittedAt: harness.clock.now(),
        decidedBy: null,
        decidedAt: null,
        decisionReason: null,
      });
      // A campaign on the listing, priced for one slot, with an impression
      // billed to the organization through the ledger.
      await harness.dataSource.transaction(async (adManager) => {
        const adScope = OrganizationScope.forSystem('ad-delivery', [organizationId]);
        const at = harness.clock.now();
        await adManager.query(
          `INSERT INTO ad_placement_rates
             (id, placement, currency, charge_unit, price_minor, effective_from, reason, created_by, created_at)
           SELECT $1, 'search_result', 'GHS', 'impression', 100, '2000-01-01', 'Scoping fixture', $2, '2000-01-01'
            WHERE NOT EXISTS (SELECT 1 FROM ad_placement_rates
                               WHERE placement = 'search_result' AND currency = 'GHS' AND charge_unit = 'impression')`,
          [crypto.randomUUID(), actorId],
        );
        const [rate] = await adManager.query<Array<{ id: string }>>(
          `SELECT id FROM ad_placement_rates
            WHERE placement = 'search_result' AND currency = 'GHS' AND charge_unit = 'impression'`,
        );
        const campaignId = crypto.randomUUID();
        await AdvertisingTables.campaigns.insert(adManager, adScope, {
          id: campaignId,
          organizationId,
          listingId,
          name: 'Scoping fixture',
          objective: AdObjective.Reach,
          placements: [AdPlacement.SearchResult],
          pricingModel: AdPricingModel.FixedPrice,
          chargeUnit: AdChargeUnit.Impression,
          currency: 'GHS',
          budgetMinor: '1000',
          targetLocalities: [],
          startsAt: at,
          endsAt: new Date(at.getTime() + 86_400_000),
          state: AdCampaignState.Active,
          version: 1,
          createdBy: actorId,
          createdAt: at,
          updatedAt: at,
          endedAt: null,
        });
        await AdvertisingTables.placements.insertMany(adManager, adScope, [
          {
            campaignId,
            organizationId,
            placement: AdPlacement.SearchResult,
            currency: 'GHS',
            chargeUnit: AdChargeUnit.Impression,
            rateId: rate!.id,
            unitPriceMinor: '100',
          },
        ]);
        const billId = crypto.randomUUID();
        const { postingId } = await harness.moduleRef.get(Ledger).post(adManager, {
          kind: LedgerPostingKind.AdvertisingBilled,
          currency: 'GHS',
          idempotencyKey: `scoping-ad-bill:${billId}`,
          source: { type: 'ad_campaign_bill', id: billId },
          reason: 'Scoping fixture',
          effectiveAt: at,
          lines: [
            debit(receivableAccount(organizationId), 100),
            credit(platformAccount(LedgerAccountType.PlatformRevenue), 100),
          ],
        });
        await AdvertisingTables.bills.insertMany(adManager, adScope, [
          {
            id: billId,
            campaignId,
            organizationId,
            currency: 'GHS',
            amountMinor: '100',
            deliveryCount: 1,
            firstDeliveredAt: at,
            lastDeliveredAt: at,
            postingId,
            billedAt: at,
          },
        ]);
        // The fixture's listing is a draft, which the trigger that prices a
        // delivery refuses: the delivery is written around that trigger,
        // because this proves scoping, not delivery (advertising.spec.ts does).
        await adManager.query(`ALTER TABLE ad_deliveries DISABLE TRIGGER ad_deliveries_charge`);
        await AdvertisingTables.deliveries.insertMany(adManager, adScope, [
          {
            id: crypto.randomUUID(),
            campaignId,
            organizationId,
            listingId,
            placement: AdPlacement.SearchResult,
            kind: AdChargeUnit.Impression,
            impressionId: null,
            pricingModel: AdPricingModel.FixedPrice,
            unitPriceMinor: '100',
            chargedMinor: '100',
            currency: 'GHS',
            viewerDigest: 'a'.repeat(32),
            dedupBucket: '1',
            deliveredAt: at,
            billId,
          },
        ]);
        await adManager.query(`ALTER TABLE ad_deliveries ENABLE TRIGGER ad_deliveries_charge`);
      });
      // An analytics event about the organization, as the recorder writes one.
      await AnalyticsTables.events.insertMany(
        harness.dataSource.manager,
        OrganizationScope.forSystem('event-reaction', [organizationId]),
        [
          {
            id: crypto.randomUUID(),
            name: AnalyticsEventName.ListingPublished,
            version: 1,
            occurredAt: harness.clock.now(),
            recordedAt: harness.clock.now(),
            sourceEventId: crypto.randomUUID(),
            correlationId: 'scoping-fixture',
            subjectKind: 'organization',
            subjectPseudonym: null,
            organizationId,
            properties: { listingId },
          },
        ],
      );
      await stayFixture({
        seller: organizationId,
        host: organizationId,
        listingId,
        propertyId,
        unitId,
        memberId: actorId,
        guestId: reporter.userId,
        calendar: true,
      });
      const { decisionId } = await takenDownProfile(harness, reporter, moderator, organizationId);
      await harness.moduleRef
        .get(AppealModerationDecisionUseCase)
        .execute(await administrator.subject(), decisionId, 'Scoping fixture appeal.');
    }
    // A stay of the owner's unit that the agency sold: a booking of both.
    await stayFixture({
      seller: agency,
      host: owner,
      listingId: listingOf.get(agency)!,
      propertyId: propertyOf.get(owner)!,
      unitId: unitOf.get(owner)!,
      memberId: agencyFounder.userId,
      guestId: reporter.userId,
      calendar: false,
    });
    // Mandates to the agency: one the caller's organization granted, one it is no party to.
    for (const [grantor, organizationId] of [
      [ownerFounder, owner],
      [otherFounder, other],
    ] as const) {
      await harness.moduleRef.get(GrantMandateUseCase).execute(await grantor.subject(), {
        grantingOrganizationId: organizationId,
        receivingOrganizationId: agency,
        propertyIds: [propertyOf.get(organizationId)!],
        intents: [ListingIntent.Sale],
        isExclusive: false,
        startsAt: harness.clock.now(),
        endsAt: new Date(harness.clock.nowMs() + 86_400_000),
        commission: { basis: CommissionBasis.Percentage, rateBasisPoints: 250 },
      });
    }
    await addMember(harness, ownerFounder, owner, caller);
    member = await caller.subject();
    staff = await officer.subject();
  });

  afterAll(async () => {
    await harness.close();
  });

  const manager = () => harness.dataSource.manager;

  it('covers every table that carries an organization column, and the lint list matches the schema', async () => {
    const rows = await harness.dataSource.query<Array<{ table_name: string }>>(
      `SELECT DISTINCT table_name FROM information_schema.columns
        WHERE table_schema = 'public'
          AND (column_name = 'organization_id' OR column_name LIKE '%\\_organization\\_id' ESCAPE '\\')
       UNION SELECT 'organizations'`,
    );
    const withOrganizationColumn = rows.map((row) => row.table_name).sort();
    const listed = OWNERSHIP.entities.map((entry) => entry.table);
    const excused = Object.keys(OWNERSHIP.notOrganizationOwned);

    // A table with an organization column must be listed, or excused with a reason.
    expect(
      withOrganizationColumn.filter((table) => !listed.includes(table) && !excused.includes(table)),
    ).toEqual([]);
    // Everything listed exists, and is proven below.
    expect(listed.filter((table) => !withOrganizationColumn.includes(table))).toEqual([]);
    expect(TABLES.map((entry) => entry.table).sort()).toEqual([...listed].sort());
  });

  describe.each(TABLES)(
    '$table',
    ({ repository, ownersOf, touch, keyIsOrganization, key = 'id' }) => {
      it('returns only the caller’s organization’s rows to a query with no filter of its own', async () => {
        const rows = await repository.find(manager(), OrganizationScope.ofSubject(member));

        expect(rows.length).toBeGreaterThan(0);
        expect(rows.every((row) => ownersOf(row).includes(owner))).toBe(true);
      });

      it('keeps the scope through counting and the query builder, and refuses where() and orWhere()', async () => {
        const scope = OrganizationScope.ofSubject(member);
        const all = await repository.find(
          manager(),
          OrganizationScope.forSystem('scheduled-sweep'),
        );
        const mine = all.filter((row) => ownersOf(row).includes(owner));

        expect(await repository.count(manager(), scope)).toBe(mine.length);
        const built = await repository.createQueryBuilder(manager(), scope, 'row').getMany();
        expect(built.every((row) => ownersOf(row).includes(owner))).toBe(true);
        expect(built).toHaveLength(mine.length);
        const builder = repository.createQueryBuilder(manager(), scope, 'row');
        expect(() => builder.where('1 = 1')).toThrow(/organization scope/);
        expect(() => builder.orWhere('1 = 1')).toThrow(/organization scope/);
      });

      it('cannot change another organization’s row, and cannot create one there', async () => {
        const theirs = (
          await repository.find(manager(), OrganizationScope.forSystem('scheduled-sweep'))
        ).find((row) => ownersOf(row).includes(other) && !ownersOf(row).includes(owner))!;
        const scope = OrganizationScope.ofSubject(member);

        if (keyIsOrganization) {
          // The row's key is its organization: filtering on it is refused, so
          // the only way to it is a scope that contains it.
          await expect(
            repository.update(
              manager(),
              scope,
              { [keyIsOrganization]: ownersOf(theirs)[0] },
              touch,
            ),
          ).rejects.toThrow(/narrowTo/);
          await expect(
            repository.delete(manager(), scope, { [keyIsOrganization]: ownersOf(theirs)[0] }),
          ).rejects.toThrow(/narrowTo/);
        } else {
          expect(
            await repository.update(manager(), scope, { [key]: theirs[key] as string }, touch),
          ).toBe(0);
          expect(await repository.delete(manager(), scope, { [key]: theirs[key] as string })).toBe(
            0,
          );
          // Still there.
          expect(
            await repository.count(manager(), OrganizationScope.forSystem('scheduled-sweep'), {
              [key]: theirs[key] as string,
            }),
          ).toBe(1);
        }
        await expect(
          repository.insert(manager(), OrganizationScope.ofSubject(member), {
            ...theirs,
            id: crypto.randomUUID(),
          }),
        ).rejects.toThrow(/inside the scope/);
      });

      it('matches nothing for an empty scope, and everything only for an explicit wide one', async () => {
        expect(await repository.find(manager(), OrganizationScope.none())).toEqual([]);
        const wide = await repository.find(
          manager(),
          OrganizationScope.platformWide(staff, [PlatformRole.VerificationOfficer]),
        );
        // Across tenants: the caller's organization and at least one other.
        expect(wide.some((row) => ownersOf(row).includes(owner))).toBe(true);
        expect(wide.some((row) => ownersOf(row).includes(other))).toBe(true);
        expect(new Set(wide.flatMap(ownersOf)).has(agency) || ownersOf === byOrganization).toBe(
          true,
        );
      });
    },
  );

  it('owner profiles exist only for owners, and an owner sees only its own', async () => {
    const mine = await OrganizationTables.ownerProfiles.find(
      manager(),
      OrganizationScope.ofSubject(member),
    );
    const agencies = await OrganizationTables.ownerProfiles.find(
      manager(),
      OrganizationScope.forSystem('scheduled-sweep').restrictTo([agency]),
    );

    expect(mine.map((profile) => profile.organizationId)).toEqual([owner]);
    expect(agencies).toEqual([]);
  });
});
