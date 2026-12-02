import { Inject, Injectable } from '@nestjs/common';
import type { LicenceStatus } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { OrganizationScope } from '@/modules/authorization/public';
import {
  licenceLapsesAt,
  licenceStatus,
  type LicenceVerificationState,
} from '../../domain/licensing';
import type { AgentProfileEntity } from '../../infrastructure/organization.entities';
import { OrganizationTables } from '../../infrastructure/organization-tables';

/** An agent profile and its licence status as of now. */
export interface AgentProfileRecord {
  readonly profile: AgentProfileEntity;
  readonly licenceStatus: LicenceStatus;
  /** When the licence itself lapses, from its expiry date in its market's zone. */
  readonly lapsesAt: Date | null;
}

/** Where licence verification states come from. The verification module supplies it. */
export type LicenceVerificationSource = (
  manager: EntityManager,
  agentProfileIds: readonly string[],
  now: Date,
) => Promise<ReadonlyMap<string, LicenceVerificationState>>;

const NO_VERIFICATION: LicenceVerificationState = { isOpen: false, approvedUntil: null };

/**
 * Licence status for agent profiles, derived on every read from the licence
 * verification and the expiry date (ORG-013, LEG-002). Never stored, so a
 * licence cannot go on reading `valid` after either lapses.
 */
@Injectable()
export class AgentLicences {
  private source: LicenceVerificationSource = () => Promise.resolve(new Map());

  constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  /** Wired at startup to the verification module's licence states. */
  useVerificationSource(source: LicenceVerificationSource): void {
    this.source = source;
  }

  async describe(
    manager: EntityManager,
    profiles: readonly AgentProfileEntity[],
  ): Promise<ReadonlyMap<string, AgentProfileRecord>> {
    if (profiles.length === 0) {
      return new Map();
    }
    const now = this.clock.now();
    const organizationIds = [...new Set(profiles.map((profile) => profile.organizationId))];
    const organizations = await OrganizationTables.organizations.find(
      manager,
      OrganizationScope.forSystem('eligibility-evaluation', organizationIds),
    );
    const countryOf = new Map(
      organizations.map((organization) => [organization.id, organization.countryCode]),
    );
    const verifications = await this.source(
      manager,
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
          verification: verifications.get(profile.id) ?? NO_VERIFICATION,
          now,
        });
        return [profile.id, { profile, licenceStatus: status, lapsesAt }];
      }),
    );
  }
}
