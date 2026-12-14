import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuthorityCondition,
  LicenceStatus,
  MandateStatus,
  OrganizationStatus,
  VerificationSubjectType,
  type ListingIntent,
} from '@officialjwise/property-booking-contracts';
import { DataSource, In, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import {
  AgentLicences,
  OrganizationQueries,
  requiresPractisingLicence,
  type OrganizationStanding,
} from '@/modules/organizations/public';
import { PropertyDirectory } from '@/modules/properties/public';
import { VerificationQueries } from '@/modules/verification/public';
import { confersAuthority, inForceAt } from '../domain/mandates';
import { MandateTables } from '../infrastructure/mandate-tables';

export interface Authority {
  readonly basis: 'ownership' | 'mandate';
  readonly mandateId: string | null;
}

export interface Eligibility {
  readonly eligible: boolean;
  /** Every unmet condition, never only the first. */
  readonly unmetConditions: readonly AuthorityCondition[];
  readonly authority: Authority | null;
  readonly evaluatedAt: Date;
}

/** The organization half of the publish gate, and the standing it was read from. */
export interface OrganizationConditions {
  readonly unmet: AuthorityCondition[];
  readonly standing: OrganizationStanding | null;
}

export interface AuthorityQuestion {
  readonly organizationId: string;
  readonly propertyId: string;
  readonly intent: ListingIntent;
  readonly at: Date;
}

/**
 * Whether an organization has authority over a property for an intent at an
 * instant (INV-D). Ownership, proven by an in-date property authority
 * verification; or a mandate that is accepted, covers the property and
 * intent, and is in its period, granted by an owner whose ownership is
 * itself verified at that instant. Read from the rows as they stand when
 * asked: a revoked or expired mandate gives no authority from that moment,
 * whether or not anything has reacted to it yet (ORG-017).
 */
@Injectable()
export class AuthorityQueries {
  constructor(
    private readonly properties: PropertyDirectory,
    private readonly verifications: VerificationQueries,
  ) {}

  async authorityOver(
    manager: EntityManager,
    question: AuthorityQuestion,
  ): Promise<Authority | null> {
    const owner = await this.properties.ownerOf(manager, question.propertyId);
    if (owner === null) {
      return null;
    }
    const ownershipVerified = await this.verifications.isVerified(
      manager,
      VerificationSubjectType.PropertyAuthority,
      question.propertyId,
      question.at,
    );
    if (!ownershipVerified) {
      return null; // nobody holds authority over a property whose ownership is unproven
    }
    if (owner === question.organizationId) {
      return { basis: 'ownership', mandateId: null };
    }
    // Mandates the owner granted to this organization over the property. The
    // scope is the asking organization's; which party it is in each row is
    // read from the row, never put in the where clause.
    const scope = OrganizationScope.forSystem('eligibility-evaluation', [question.organizationId]);
    const coverages = (
      await MandateTables.coverages.find(manager, scope, {
        where: { propertyId: question.propertyId, intent: question.intent },
        take: 50,
      })
    ).filter(
      (coverage) =>
        coverage.receivingOrganizationId === question.organizationId &&
        coverage.grantingOrganizationId === owner,
    );
    if (coverages.length === 0) {
      return null;
    }
    const mandateIds = [...new Set(coverages.map((coverage) => coverage.mandateId))];
    const mandates = await MandateTables.mandates.find(manager, scope, {
      where: { id: In(mandateIds), status: MandateStatus.Active },
    });
    const versions = await MandateTables.versions.find(manager, scope, {
      where: { mandateId: In(mandateIds) },
      take: 500,
    });
    for (const mandate of mandates) {
      if (mandate.grantingOrganizationId !== owner) {
        continue;
      }
      const terms = inForceAt(
        versions.filter((version) => version.mandateId === mandate.id),
        question.at,
      );
      if (
        terms &&
        confersAuthority(
          {
            status: mandate.status,
            startsAt: terms.startsAt,
            endsAt: terms.endsAt,
            intents: [question.intent],
          },
          question.intent,
          question.at,
        )
      ) {
        return { basis: 'mandate', mandateId: mandate.id };
      }
    }
    return null;
  }
}

/**
 * Whether an organization may act on a property now: publish it (phase 3's
 * gate calls this for the authority conditions) or have an agent assigned a
 * viewing of it (phase 5). Every unmet condition is returned. INV-D3: an
 * organization leaving `active`, its legal verification lapsing, the agent's
 * licence lapsing or its verification ending, and a mandate ending all show
 * at the instant they happen.
 */
@Injectable()
export class EligibilityQueries {
  constructor(
    private readonly organizations: OrganizationQueries,
    private readonly verifications: VerificationQueries,
    private readonly licences: AgentLicences,
    private readonly authority: AuthorityQueries,
  ) {}

  /** For publishing, with `agentUserId` as the member publishing. */
  forPublishing(
    manager: EntityManager,
    question: AuthorityQuestion & { readonly agentUserId: string },
  ): Promise<Eligibility> {
    return this.evaluate(manager, question);
  }

  /** For assigning `agentUserId` a viewing of the property (phase 5). */
  forViewingAssignment(
    manager: EntityManager,
    question: AuthorityQuestion & { readonly agentUserId: string },
  ): Promise<Eligibility> {
    return this.evaluate(manager, question);
  }

  /**
   * The publish gate's organization conditions on their own: the
   * organization is `active`, and its legal verification is in force at
   * `at`. Every unmet one, read from the rows as they stand. The gate
   * evaluates exactly these, through this method, and so does anything else
   * that must exist only while the organization does, such as its
   * storefront (ADS-001, ADS-002). A second copy of them could drift.
   */
  async organizationConditions(
    manager: EntityManager,
    organizationId: string,
    at: Date,
  ): Promise<OrganizationConditions> {
    const unmet: AuthorityCondition[] = [];
    const standing = await this.organizations.standingOf(manager, organizationId);
    if (standing?.status !== OrganizationStatus.Active) {
      unmet.push(AuthorityCondition.OrganizationActive);
    }
    const verified = await this.verifications.isVerified(
      manager,
      VerificationSubjectType.OrganizationLegal,
      organizationId,
      at,
    );
    if (!verified) {
      unmet.push(AuthorityCondition.OrganizationVerified);
    }
    return { unmet, standing };
  }

  private async evaluate(
    manager: EntityManager,
    question: AuthorityQuestion & { readonly agentUserId: string },
  ): Promise<Eligibility> {
    const { unmet, standing } = await this.organizationConditions(
      manager,
      question.organizationId,
      question.at,
    );
    if (standing === null || requiresPractisingLicence(standing)) {
      const licence = await this.licences.statusOf(
        manager,
        question.organizationId,
        question.agentUserId,
        question.at,
      );
      if (licence !== LicenceStatus.Valid) {
        unmet.push(AuthorityCondition.LicenceValid);
      }
    }
    const authority = await this.authority.authorityOver(manager, question);
    if (authority === null) {
      unmet.push(AuthorityCondition.AuthorityHeld);
    }
    return {
      eligible: unmet.length === 0,
      unmetConditions: unmet,
      authority,
      evaluatedAt: question.at,
    };
  }
}

/**
 * `GET /organizations/{organizationId}/publishing-eligibility`. The caller,
 * as the publishing agent, asks whether their organization may publish a
 * property for an intent right now.
 */
@Injectable()
export class CheckPublishingEligibilityUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly eligibility: EligibilityQueries,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    propertyId: string,
    intent: ListingIntent,
  ): Promise<Eligibility> {
    this.authorization.ensure(subject, Action.AuthorityRead, {
      type: 'organization',
      id: organizationId,
    });
    return this.eligibility.forPublishing(this.dataSource.manager, {
      organizationId,
      agentUserId: subject.userId,
      propertyId,
      intent,
      at: this.clock.now(),
    });
  }
}
