import { Injectable } from '@nestjs/common';
import {
  AuthorityCondition,
  ModeratedContentType,
  StorefrontCondition,
  StorefrontRevisionStatus,
} from '@officialjwise/property-booking-contracts';
import { IsNull, type EntityManager } from 'typeorm';
import { OrganizationScope } from '@/modules/authorization/public';
import { EligibilityQueries } from '@/modules/mandates/public';
import { ModerationQueries } from '@/modules/moderation/public';
import {
  AgentLicences,
  requiresPractisingLicence,
  type AgentProfileRecord,
  type OrganizationStanding,
} from '@/modules/organizations/public';
import type {
  StorefrontRevisionEntity,
  StorefrontSlugEntity,
} from '../infrastructure/storefront.entities';
import { StorefrontTables } from '../infrastructure/storefront-tables';

/** Everything that decides whether a storefront is public at an instant, read at that instant. */
export interface StorefrontStanding {
  /** Every unmet condition; empty exactly when the storefront is public. */
  readonly unmet: readonly StorefrontCondition[];
  readonly standing: OrganizationStanding | null;
  /** ADS-004: the market licenses agency practice. */
  readonly licenceRequired: boolean;
  /** Valid licences of active members, when `licenceRequired`. */
  readonly licences: readonly AgentProfileRecord[];
  /** The latest approved revision: what the public sees. */
  readonly approved: StorefrontRevisionEntity | null;
}

const FROM_GATE: Readonly<Partial<Record<AuthorityCondition, StorefrontCondition>>> = {
  [AuthorityCondition.OrganizationActive]: StorefrontCondition.OrganizationActive,
  [AuthorityCondition.OrganizationVerified]: StorefrontCondition.OrganizationVerified,
};

/**
 * Whether a storefront is public at `at` (ADS-001 to ADS-004), with every
 * reason it is not.
 *
 * The organization's half is the publish gate's own, through
 * `EligibilityQueries.organizationConditions`: active, and its legal
 * verification in force at `at`. Nothing about it is stored or cached, so a
 * suspension, a verification lapsing at its `valid_until`, or a direct write
 * to either row hides the storefront on the next read, before any job or
 * event has run.
 *
 * The rest is the storefront's own:
 * - in a market that licenses agency practice, an active member holds a
 *   valid licence to show, by phase 2's derivation;
 * - a moderator has approved its content;
 * - its organization's profile is not taken down (TRU-029). A takedown of
 *   the profile takes the storefront with it, since the storefront is that
 *   profile's public page.
 */
@Injectable()
export class StorefrontVisibility {
  constructor(
    private readonly eligibility: EligibilityQueries,
    private readonly licences: AgentLicences,
    private readonly moderation: ModerationQueries,
  ) {}

  async evaluate(
    manager: EntityManager,
    organizationId: string,
    at: Date,
  ): Promise<StorefrontStanding> {
    const organization = await this.eligibility.organizationConditions(manager, organizationId, at);
    const unmet = organization.unmet.flatMap((condition) => {
      const mapped = FROM_GATE[condition];
      return mapped ? [mapped] : [];
    });
    const licenceRequired =
      organization.standing !== null && requiresPractisingLicence(organization.standing);
    const licences = licenceRequired
      ? await this.licences.validLicencesOf(manager, organizationId, at)
      : [];
    if (licenceRequired && licences.length === 0) {
      unmet.push(StorefrontCondition.LicenceValid);
    }
    const approved = await latestApproved(manager, organizationId);
    if (!approved) {
      unmet.push(StorefrontCondition.ContentApproved);
    }
    if (await this.moderation.isTakenDown(manager, ModeratedContentType.Profile, organizationId)) {
      unmet.push(StorefrontCondition.NotTakenDown);
    }
    return { unmet, standing: organization.standing, licenceRequired, licences, approved };
  }
}

/** The latest approved revision of an organization's storefront, or null. */
export async function latestApproved(
  manager: EntityManager,
  organizationId: string,
): Promise<StorefrontRevisionEntity | null> {
  const [approved] = await StorefrontTables.revisions.find(
    manager,
    OrganizationScope.forSystem('public-read', [organizationId]),
    {
      where: { status: StorefrontRevisionStatus.Approved },
      order: { version: 'DESC' },
      take: 1,
    },
  );
  return approved ?? null;
}

/** The slug an organization's storefront holds now, or null. */
export function currentSlugOf(
  manager: EntityManager,
  organizationId: string,
): Promise<StorefrontSlugEntity | null> {
  return StorefrontTables.slugs.findOne(
    manager,
    OrganizationScope.forSystem('public-read', [organizationId]),
    { releasedAt: IsNull() },
  );
}

/**
 * Which organization holds `slug` now, or null. A released slug resolves to
 * nobody, during its cooling-off period and after it: a storefront's old
 * address never shows it, and never shows the next holder until the period
 * has passed.
 */
export async function holderOf(manager: EntityManager, slug: string): Promise<string | null> {
  const claim = await StorefrontTables.slugs.findOne(
    manager,
    OrganizationScope.forSystem('public-read'),
    { slug, releasedAt: IsNull() },
  );
  return claim?.organizationId ?? null;
}
