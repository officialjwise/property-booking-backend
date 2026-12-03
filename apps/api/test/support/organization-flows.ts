import {
  OrganizationRole,
  OrganizationType,
  type PlatformRole,
} from '@officialjwise/property-booking-contracts';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import {
  AcceptInvitationUseCase,
  InviteMemberUseCase,
} from '../../src/modules/organizations/application/invitations/invitation.use-cases';
import type { MembershipRecord } from '../../src/modules/organizations/application/memberships/membership-describer';
import {
  CreateOrganizationUseCase,
  type CreateOrganizationInput,
} from '../../src/modules/organizations/application/organizations/create-organization.use-case';
import { createActiveUser, createStaffMember, signIn, subjectOf } from './identity-flows';
import type { ApplicationHarness } from './identity-harness';

/** A signed-in person whose subject is rebuilt on demand, as the next request would build it. */
export interface Person {
  readonly userId: string;
  readonly email: string;
  readonly accessToken: string;
  /** The subject as of now: memberships are re-resolved on every call. */
  subject(): Promise<UserSubject>;
}

export async function person(harness: ApplicationHarness, email: string): Promise<Person> {
  const userId = await createActiveUser(harness, email);
  const { accessToken } = await signIn(harness, email);
  return { userId, email, accessToken, subject: () => subjectOf(harness, accessToken) };
}

/** Platform staff in a multi-factor session. */
export async function staffPerson(
  harness: ApplicationHarness,
  email: string,
  roles: readonly PlatformRole[],
): Promise<Person> {
  const member = await createStaffMember(harness, email, roles);
  const { accessToken } = member.tokens;
  return {
    userId: member.userId,
    email,
    accessToken,
    subject: () => subjectOf(harness, accessToken),
  };
}

export async function createOrganization(
  harness: ApplicationHarness,
  founder: Person,
  input: Partial<CreateOrganizationInput> = {},
): Promise<string> {
  const record = await harness.moduleRef
    .get(CreateOrganizationUseCase)
    .execute(await founder.subject(), {
      type: OrganizationType.Agency,
      legalName: 'Accra Homes Limited',
      displayName: 'Accra Homes',
      countryCode: 'GH',
      ...input,
    });
  return record.organization.id;
}

/** Invites `invitee` as `role` and has them accept, through the use-cases. */
export async function addMember(
  harness: ApplicationHarness,
  administrator: Person,
  organizationId: string,
  invitee: Person,
  role: OrganizationRole = OrganizationRole.Agent,
): Promise<MembershipRecord> {
  const { invitation } = await harness.moduleRef
    .get(InviteMemberUseCase)
    .execute(await administrator.subject(), organizationId, { email: invitee.email, role });
  return harness.moduleRef
    .get(AcceptInvitationUseCase)
    .execute(await invitee.subject(), invitation.id);
}
