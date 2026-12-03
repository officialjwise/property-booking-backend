import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ModeratedContentType,
  OrganizationStatus,
  VerificationSubjectType,
  type VerificationSummary,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { notFound } from '@/common/errors/app-error';
import { OrganizationScope } from '@/modules/authorization/public';
import { ModerationQueries } from '@/modules/moderation/public';
import { VerificationQueries } from '@/modules/verification/public';
import type { OrganizationEntity } from '../../infrastructure/organization.entities';
import { OrganizationTables } from '../../infrastructure/organization-tables';

/** What the public may see of an organization, and the verifications behind its trust signals. */
export interface PublicProfileRecord {
  readonly organization: OrganizationEntity;
  readonly verifications: readonly VerificationSummary[];
}

/**
 * The verifications that show publicly as trust signals: what the
 * organization is, never who its people are or how it is paid (TRU-022).
 */
const SHOWN_PUBLICLY = [VerificationSubjectType.OrganizationLegal] as const;

/**
 * `GET /organizations/{organizationId}/public-profile`. Public. TRU-022 to
 * TRU-025, TRU-029. Only an active organization has a public profile, and
 * not while it is taken down: anything else is not found. Its trust signals
 * are computed from the approvals in force when asked, so one that has
 * lapsed or ended is gone at once, before any sweep. A trust signal is a
 * verification's kind, level and end of validity, and nothing else: no
 * evidence, reason, officer or document field reaches this route.
 */
@Injectable()
export class GetPublicOrganizationProfileUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly verification: VerificationQueries,
    private readonly moderation: ModerationQueries,
  ) {}

  async execute(organizationId: string): Promise<PublicProfileRecord> {
    const manager = this.dataSource.manager;
    const organization = await OrganizationTables.organizations.findOne(
      manager,
      OrganizationScope.forSystem('public-read', [organizationId]),
      {},
    );
    if (
      !organization ||
      organization.status !== OrganizationStatus.Active ||
      (await this.moderation.isTakenDown(manager, ModeratedContentType.Profile, organizationId))
    ) {
      throw notFound('Organization');
    }
    const now = this.clock.now();
    const verifications: VerificationSummary[] = [];
    for (const subjectType of SHOWN_PUBLICLY) {
      const current = await this.verification.currentApprovalOf(
        manager,
        subjectType,
        organizationId,
        now,
      );
      if (current) {
        verifications.push(current);
      }
    }
    return { organization, verifications };
  }
}
