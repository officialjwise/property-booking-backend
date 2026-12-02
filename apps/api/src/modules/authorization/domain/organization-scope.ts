import type { OrganizationRole, PlatformRole } from '@officialjwise/property-booking-contracts';
import { holdsEffectiveRole, type Subject } from './subject';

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
}
