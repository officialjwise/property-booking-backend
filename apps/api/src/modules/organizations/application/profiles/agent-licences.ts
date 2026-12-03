import { Inject, Injectable } from '@nestjs/common';
import {
  LicenceStatus as LicenceStatusValues,
  VerificationSubjectType,
  type LicenceStatus,
} from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { OrganizationScope } from '@/modules/authorization/public';
import { VerificationQueries } from '@/modules/verification/public';
import { licenceLapsesAt, licenceStatus } from '../../domain/licensing';
import type { AgentProfileEntity } from '../../infrastructure/organization.entities';
import { OrganizationTables } from '../../infrastructure/organization-tables';

const NO_VERIFICATION = { isOpen: false, isApprovedNow: false, wasApproved: false };

/** An agent profile and its licence status as of now. */
export interface AgentProfileRecord {
  readonly profile: AgentProfileEntity;
  readonly licenceStatus: LicenceStatus;
  /** When the licence itself lapses, from its expiry date in its market's zone. */
  readonly lapsesAt: Date | null;
}

/**
 * Licence status for agent profiles, derived on every read from the licence
 * verification (`agency_licence`, subject: the profile) and the expiry date
 * (ORG-013, LEG-002). Never stored, so a licence cannot go on reading `valid`
 * after either lapses.
 */
@Injectable()
export class AgentLicences {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly verifications: VerificationQueries,
  ) {}

  async describe(
    manager: EntityManager,
    profiles: readonly AgentProfileEntity[],
    at?: Date,
  ): Promise<ReadonlyMap<string, AgentProfileRecord>> {
    if (profiles.length === 0) {
      return new Map();
    }
    const now = at ?? this.clock.now();
    const organizationIds = [...new Set(profiles.map((profile) => profile.organizationId))];
    const organizations = await OrganizationTables.organizations.find(
      manager,
      OrganizationScope.forSystem('eligibility-evaluation', organizationIds),
    );
    const countryOf = new Map(
      organizations.map((organization) => [organization.id, organization.countryCode]),
    );
    const states = await this.verifications.statesOf(
      manager,
      VerificationSubjectType.AgencyLicence,
      profiles.map((profile) => profile.id),
      now,
    );
    return new Map(
      profiles.map((profile) => {
        const lapsesAt =
          profile.licenceExpiresOn === null
            ? null
            : licenceLapsesAt(
                profile.licenceExpiresOn,
                countryOf.get(profile.organizationId) ?? '',
              );
        const status = licenceStatus({
          hasLicence: profile.licenceNumber !== null,
          lapsesAt,
          verification: states.get(profile.id) ?? NO_VERIFICATION,
          now,
        });
        return [profile.id, { profile, licenceStatus: status, lapsesAt }];
      }),
    );
  }

  /**
   * The licence status of a member's agent profile at `at`, or `not_recorded`
   * when they have none. TRU-017, INV-D3: read at the instant asked.
   */
  async statusOf(
    manager: EntityManager,
    organizationId: string,
    userId: string,
    at: Date,
  ): Promise<LicenceStatus> {
    const profile = await OrganizationTables.agentProfiles.findOne(
      manager,
      OrganizationScope.forSystem('eligibility-evaluation', [organizationId]),
      { userId },
    );
    if (!profile) {
      return LicenceStatusValues.NotRecorded;
    }
    return (await this.describe(manager, [profile], at)).get(profile.id)!.licenceStatus;
  }
}
