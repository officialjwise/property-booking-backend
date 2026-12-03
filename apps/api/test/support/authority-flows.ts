import { randomUUID } from 'node:crypto';
import {
  CommissionBasis,
  ListingIntent,
  OrganizationType,
  OwnerKind,
  PlatformRole,
  VerificationSubjectType,
  asIsoDate,
} from '@officialjwise/property-booking-contracts';
import {
  AcceptMandateUseCase,
  GrantMandateUseCase,
  type GrantMandateInput,
} from '../../src/modules/mandates/application/mandate.use-cases';
import { PutAgentProfileUseCase } from '../../src/modules/organizations/application/profiles/put-agent-profile.use-case';
import { PropertyDirectory } from '../../src/modules/properties/application/property-directory';
import type { ApplicationHarness } from './identity-harness';
import { createOrganization, person, staffPerson, type Person } from './organization-flows';
import { approve, submittedCase, verifyOrganization } from './verification-flows';

const DAY_MS = 86_400_000;

export interface AuthorityWorld {
  readonly officer: Person;
  readonly owner: Person;
  readonly ownerOrganization: string;
  readonly propertyId: string;
  readonly agent: Person;
  readonly agency: string;
  readonly agentProfileId: string;
  /** The agent's licence verification case. */
  readonly licenceCaseId: string;
  /** The agency's legal verification case. */
  readonly agencyLegalCaseId: string;
}

/** Records a property's identity for its owner, as phase 3's catalogue will. */
export async function registerProperty(
  harness: ApplicationHarness,
  owner: Person,
  organizationId: string,
): Promise<string> {
  const id = randomUUID();
  await harness.dataSource.transaction((manager) =>
    harness.moduleRef
      .get(PropertyDirectory)
      .register(manager, { organizationId, createdBy: owner.userId }, id, harness.clock.now()),
  );
  return id;
}

/**
 * An owner whose ownership of a property is verified, and an agency in a
 * licensed market (Ghana) whose legal existence and whose agent's licence are
 * verified: everything authority needs except the mandate between them.
 */
export async function authorityWorld(harness: ApplicationHarness): Promise<AuthorityWorld> {
  const officer = await staffPerson(harness, 'officer@platform.test', [
    PlatformRole.VerificationOfficer,
  ]);
  const owner = await person(harness, 'owner@owner.test');
  const ownerOrganization = await createOrganization(harness, owner, {
    type: OrganizationType.Owner,
    ownerKind: OwnerKind.Individual,
    legalName: 'Mensah Family',
    displayName: 'Mensah Family',
  });
  await verifyOrganization(harness, owner, officer, ownerOrganization);
  const propertyId = await registerProperty(harness, owner, ownerOrganization);
  const authorityCase = await submittedCase(
    harness,
    owner,
    ownerOrganization,
    VerificationSubjectType.PropertyAuthority,
    propertyId,
  );
  await approve(harness, officer, authorityCase);

  const agent = await person(harness, 'agent@agency.test');
  const agency = await createOrganization(harness, agent);
  const agencyLegalCaseId = await verifyOrganization(harness, agent, officer, agency, 365);
  const { profile } = await harness.moduleRef
    .get(PutAgentProfileUseCase)
    .execute(await agent.subject(), agency, agent.userId, {
      licenceNumber: 'REAC/B/2026/77',
      licenceClass: 'broker',
      issuingAuthority: 'Real Estate Agency Council',
      licenceExpiresOn: asIsoDate('2027-12-31'),
    });
  const licenceCaseId = await submittedCase(
    harness,
    agent,
    agency,
    VerificationSubjectType.AgencyLicence,
    profile.id,
  );
  await approve(harness, officer, licenceCaseId, 200);
  return {
    officer,
    owner,
    ownerOrganization,
    propertyId,
    agent,
    agency,
    agentProfileId: profile.id,
    licenceCaseId,
    agencyLegalCaseId,
  };
}

export function mandateTerms(
  harness: ApplicationHarness,
  world: AuthorityWorld,
  changes: Partial<GrantMandateInput> = {},
): GrantMandateInput {
  const now = harness.clock.nowMs();
  return {
    grantingOrganizationId: world.ownerOrganization,
    receivingOrganizationId: world.agency,
    propertyIds: [world.propertyId],
    intents: [ListingIntent.Sale],
    isExclusive: true,
    startsAt: new Date(now),
    endsAt: new Date(now + 90 * DAY_MS),
    commission: { basis: CommissionBasis.Percentage, rateBasisPoints: 250 },
    ...changes,
  };
}

/** The owner grants, the agency accepts. Returns the mandate id. */
export async function grantedMandate(
  harness: ApplicationHarness,
  world: AuthorityWorld,
  changes: Partial<GrantMandateInput> = {},
): Promise<string> {
  const { mandate } = await harness.moduleRef
    .get(GrantMandateUseCase)
    .execute(await world.owner.subject(), mandateTerms(harness, world, changes));
  await harness.moduleRef
    .get(AcceptMandateUseCase)
    .execute(await world.agent.subject(), mandate.id);
  return mandate.id;
}
