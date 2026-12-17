import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  PlatformRole,
  type CursorPage,
  type CursorPageQuery,
  type OrganizationStatus,
  type OrganizationType,
  type PayoutSchedule,
} from '@officialjwise/property-booking-contracts';
import { DataSource, LessThanOrEqual, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { notFound } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import type { CommercialTermsEntity } from '../../infrastructure/organization.entities';
import { OrganizationTables } from '../../infrastructure/organization-tables';
import { lockOrganization, scopeOf } from '../shared/organization-access';

const TERMS_STAFF = [PlatformRole.Administrator, PlatformRole.FinanceOperator];

/**
 * `POST /admin/organizations/{organizationId}/commercial-terms`. ORG-024,
 * ORG-025, ORG-027. A new version, effective now; earlier versions stay as
 * they were, so the terms in force at any instant can be read back (ORG-026).
 */
@Injectable()
export class SetCommercialTermsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    terms: { readonly commissionRateBasisPoints: number; readonly payoutSchedule: PayoutSchedule },
  ): Promise<CommercialTermsEntity> {
    this.authorization.ensure(subject, Action.CommercialTermsSet, {
      type: 'organization',
      id: organizationId,
    });
    const scope = OrganizationScope.platformWide(subject, TERMS_STAFF).narrowTo(organizationId);
    return this.dataSource.transaction(async (manager) => {
      // Versions of one organization's terms are numbered under its lock.
      if (!(await lockOrganization(manager, scope, organizationId))) {
        throw notFound('Organization');
      }
      const [latest] = await OrganizationTables.commercialTerms.find(manager, scope, {
        order: { version: 'DESC' },
        take: 1,
      });
      const now = this.clock.now();
      const version = await OrganizationTables.commercialTerms.insert(manager, scope, {
        id: randomUUID(),
        organizationId,
        version: (latest?.version ?? 0) + 1,
        commissionRateBasisPoints: terms.commissionRateBasisPoints,
        payoutSchedule: terms.payoutSchedule,
        effectiveFrom: now,
        setBy: subject.userId,
        createdAt: now,
      });
      await this.audit.record(
        {
          action: AuditAction.CommercialTermsSet,
          actorType: 'user',
          actorId: subject.userId,
          organizationId,
          targetType: 'commercial_terms_version',
          targetId: version.id,
          metadata: {
            version: version.version,
            commissionRateBasisPoints: version.commissionRateBasisPoints,
            payoutSchedule: version.payoutSchedule,
          },
        },
        manager,
      );
      return version;
    });
  }
}

/** `GET /organizations/{organizationId}/commercial-terms`. Every version, newest first. */
@Injectable()
export class ListCommercialTermsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<CommercialTermsEntity>> {
    this.authorization.ensure(subject, Action.CommercialTermsRead, {
      type: 'organization',
      id: organizationId,
    });
    const scope = scopeOf(subject, TERMS_STAFF).narrowTo(organizationId);
    const rows = await keysetPage(
      OrganizationTables.commercialTerms.createQueryBuilder(
        this.dataSource.manager,
        scope,
        'terms',
      ),
      'terms',
      'effectiveFrom',
      query,
    ).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.effectiveFrom, id: row.id }),
      (row) => row,
    );
  }
}

/** What another module may know of an organization's standing. */
export interface OrganizationStanding {
  readonly status: OrganizationStatus;
  readonly type: OrganizationType;
  readonly countryCode: string;
  /** The name it trades under, as shown to the public. */
  readonly displayName: string;
}

/**
 * Read-only facts about organizations for other modules: their standing,
 * and the commercial terms in force at an instant (ORG-026, for settlement
 * in phase 7).
 */
@Injectable()
export class OrganizationQueries {
  async standingOf(
    manager: EntityManager,
    organizationId: string,
  ): Promise<OrganizationStanding | null> {
    const organization = await OrganizationTables.organizations.findOne(
      manager,
      OrganizationScope.forSystem('eligibility-evaluation', [organizationId]),
      {},
    );
    return organization
      ? {
          status: organization.status,
          type: organization.type,
          countryCode: organization.countryCode,
          displayName: organization.displayName,
        }
      : null;
  }

  /** Display names by organization id, for a list that names several. */
  async displayNamesOf(
    manager: EntityManager,
    organizationIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    const organizations = await OrganizationTables.organizations.find(
      manager,
      OrganizationScope.forSystem('eligibility-evaluation', organizationIds),
    );
    return new Map(
      organizations.map((organization) => [organization.id, organization.displayName]),
    );
  }

  async termsInForceAt(
    manager: EntityManager,
    organizationId: string,
    at: Date,
  ): Promise<CommercialTermsEntity | null> {
    const [inForce] = await OrganizationTables.commercialTerms.find(
      manager,
      OrganizationScope.forSystem('eligibility-evaluation', [organizationId]),
      {
        where: { effectiveFrom: LessThanOrEqual(at) },
        order: { effectiveFrom: 'DESC', version: 'DESC' },
        take: 1,
      },
    );
    return inForce ?? null;
  }
}
