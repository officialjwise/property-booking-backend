import type { OrganizationRole, PlatformRole } from '@officialjwise/property-booking-contracts';
import { holdsEffectiveRole, type Subject } from './subject';

/**
 * Work the system does across tenants on nobody's request: resolving whose
 * memberships a session carries, reacting to a committed event, sweeping for
 * expiry. Each is named here so that every cross-tenant read by the system is
 * greppable and adding one is a reviewed line, as ADR-0008 requires of every
 * bypass.
 */
export type SystemTask =
  /** Building a subject: which organizations a person belongs to. Runs before any scope exists. */
  | 'membership-resolution'
  /** Invitations addressed to the signed-in person, across the organizations that sent them. */
  | 'own-invitations'
  /** Creating an organization, whose id no scope can contain until it exists. */
  | 'organization-creation'
  /** Accepting an invitation, by a person who is not yet a member. */
  | 'invitation-acceptance'
  /** Reacting to an event that names the organizations concerned. */
  | 'event-reaction'
  /** Deciding whether an organization may act: publish, be assigned a viewing. */
  | 'eligibility-evaluation'
  /** Scheduled expiry and retention sweeps. */
  | 'scheduled-sweep'
  /** Resolving the owner of something verified, reported or moderated. */
  | 'subject-resolution'
  /**
   * Recording a report about an organization's published content, made by
   * someone outside it. The organization comes from the content, never the request.
   */
  | 'content-report'
  /** What anyone may see of an organization: its public profile. */
  | 'public-read'
  /**
   * The partner feed: which published listings, across organizations, a
   * contracted partner may be offered. What a partner is given is the
   * public read's, through the feed's allowlist.
   */
  | 'partner-feed'
  /**
   * Describing a listing's property and unit: to the organization that lists
   * it, which may hold a mandate rather than own it, or to the public as the
   * listing's display policy allows. Never the land title reference.
   */
  | 'catalogue-presentation'
  /**
   * The public search index: kept in step with publication by events, and
   * read by anyone. Its rows hold only what a public read may show.
   */
  | 'search-index'
  /**
   * A party who is not a member reaching an organization's row as that
   * party: the person who enquired, made an offer or is to view. The row is
   * found by its id, and the policy decides on the party it names.
   */
  | 'participant-access'
  /**
   * Short stays: a unit's calendar, rates and policies read and consumed for
   * a guest's quote, hold or booking, and a booking reached by its id before
   * the policy decides on the parties it names. The organization comes from
   * the unit or the booking row, never the request.
   */
  | 'stay-inventory'
  /**
   * Live tracking deciding, at each read and each delivery, whether a
   * session may still be seen: across organizations, because a delivery's
   * recipient is a person, not a member (TRK-025).
   */
  | 'live-tracking'
  /**
   * Listing fees: an invoice reached by its id before the policy decides on
   * the organization it bills, or by the provider reference a verified
   * payment event names. The organization comes from the invoice or the
   * listing row, never the request (ADR-0010).
   */
  | 'fee-billing'
  /**
   * Subscriptions: an invoice reached by its id before the policy decides on
   * the organization it bills, or by the provider reference a verified
   * payment event names; the billing job walking every open subscription;
   * and an organization's entitlements read for another module's decision.
   * The organization comes from the row, never the request (ADS-020 to
   * ADS-024).
   */
  | 'subscription-billing'
  /**
   * Advertising: serving a campaign's listing on a public surface, counting
   * its impressions and clicks, and billing what it delivered. The
   * organization comes from the campaign row, never the request (ADS-013 to
   * ADS-017).
   */
  | 'ad-delivery'
  /**
   * The staff overview: how many rows there are in each state, across every
   * organization, and since when work has waited. Counts and instants only,
   * never a row (ADM-008).
   */
  | 'staff-overview';

/**
 * The set of organizations a query may read or write. ORG-006.
 *
 * Derived from the subject, never from request input, and consumed by the
 * data access layer (`TenantScopedRepository`), so a query built without an
 * explicit organization filter still cannot reach another tenant's rows. An
 * empty scope matches nothing: the failure mode of a forgotten membership is
 * an empty page, not a leak.
 */
export class OrganizationScope {
  private constructor(
    private readonly ids: ReadonlySet<string>,
    /** Staff acting across tenants. Only constructible from an effective platform role. */
    readonly isPlatformWide: boolean,
  ) {}

  /** Every organization the subject is a member of, optionally only where it holds one of `roles`. */
  static ofSubject(subject: Subject, roles?: readonly OrganizationRole[]): OrganizationScope {
    if (subject.kind !== 'user') {
      return OrganizationScope.none();
    }
    const ids = subject.memberships
      .filter((membership) => roles === undefined || roles.includes(membership.role))
      .map((membership) => membership.organizationId);
    return new OrganizationScope(new Set(ids), false);
  }

  static none(): OrganizationScope {
    return new OrganizationScope(new Set(), false);
  }

  /**
   * For moderation and verification work that genuinely spans tenants. The
   * caller must already hold one of `roles` in a multi-factor session; asking
   * for a platform-wide scope without one is a programming error, not a
   * denial, because the use-case should have authorized first.
   */
  static platformWide(subject: Subject, roles: readonly PlatformRole[]): OrganizationScope {
    if (subject.kind !== 'user' || !holdsEffectiveRole(subject, roles)) {
      throw new Error('A platform-wide organization scope requires an effective platform role');
    }
    return new OrganizationScope(new Set(), true);
  }

  /**
   * For the system acting on nobody's request, named by `task`. With
   * `organizationIds`, exactly those organizations; without, every
   * organization, which is for sweeps and resolution only. Never built from
   * request input: the ids come from committed state, such as an event or a
   * row the caller was authorized to act on.
   */
  static forSystem(task: SystemTask, organizationIds?: readonly string[]): OrganizationScope {
    void task; // the name is for the reader and for grep, not for the scope
    return organizationIds === undefined
      ? new OrganizationScope(new Set(), true)
      : new OrganizationScope(new Set(organizationIds), false);
  }

  get isEmpty(): boolean {
    return !this.isPlatformWide && this.ids.size === 0;
  }

  /** Sorted, so a query built from the scope is deterministic. */
  get organizationIds(): readonly string[] {
    return [...this.ids].sort();
  }

  includes(organizationId: string): boolean {
    return this.isPlatformWide || this.ids.has(organizationId);
  }

  /** Restrict to one organization. Outside the scope, the result is empty, not an error. */
  narrowTo(organizationId: string): OrganizationScope {
    return this.includes(organizationId)
      ? new OrganizationScope(new Set([organizationId]), false)
      : OrganizationScope.none();
  }

  /** Restrict to several organizations. Those outside the scope are dropped, never added. */
  restrictTo(organizationIds: readonly string[]): OrganizationScope {
    return new OrganizationScope(
      new Set(organizationIds.filter((organizationId) => this.includes(organizationId))),
      false,
    );
  }
}
